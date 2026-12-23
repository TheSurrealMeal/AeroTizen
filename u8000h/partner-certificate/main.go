// Gets a partner certificate for one Samsung TV, with the owner's own Samsung account.
//
// Samsung TVs only start an app's background service by themselves when the app is signed with a
// partner certificate. This asks Samsung for one, in the way that Samsung's own Certificate Manager
// and the open-source tools AeroTizen and Apps2Samsung do: the sign-in happens on Samsung's page in
// the browser, which hands back a token that is used for two requests and never stored.
//
// The author certificate stays the same, so the TV accepts the result as an update.
//
//	partner-certificate FROM TO
//
// FROM is the folder with the TV's present certificate, named after the TV's device ID. TO is the
// folder for the new set. Exit codes: 0 done, 1 something went wrong, 2 wrong use, 3 no sign-in,
// 4 Samsung gave no partner certificate.
package main

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	_ "crypto/sha1"
	_ "crypto/sha512"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	_ "embed"
	"encoding/asn1"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"software.sslmate.com/src/go-pkcs12"
)

const (
	clientID        = "v285zxnl3h"
	callback        = "http://localhost:4794/signin/callback"
	callbackPath    = "/signin/callback"
	callbackPort    = "4794"
	signInTime      = 5 * time.Minute
	requestTime     = 60 * time.Second
	maxAnswer       = 64 * 1024
	maxCertificate  = 1024 * 1024
	exitFailed      = 1
	exitWrongUse    = 2
	exitNoSignIn    = 3
	exitNoneGiven   = 4
	authorFile      = "author.p12"
	passwordFile    = "password.txt"
	profileFile     = "device-profile.xml"
	distributorFile = "distributor.p12"
)

// Set at build time only to rehearse against a stand-in for Samsung.
var (
	signInPage  = "https://account.samsung.com/accounts/be1dce529476c1a6d407c4c7578c31bd/signInGate"
	certificate = "https://svdca.samsungqbe.com"
)

//go:embed partner-ca.crt
var partnerCA []byte

type failure struct {
	code int
	text string
}

func (f failure) Error() string { return f.text }

type account struct {
	Token string `json:"access_token"`
	User  string `json:"userId"`
	Email string `json:"inputEmailID"`
}

func main() {
	err := run(os.Args[1:])
	if err == nil {
		return
	}
	fmt.Fprintln(os.Stderr, err)
	var f failure
	if errors.As(err, &f) {
		os.Exit(f.code)
	}
	os.Exit(exitFailed)
}

func run(args []string) error {
	if len(args) != 2 {
		return failure{exitWrongUse, "usage: partner-certificate FROM TO"}
	}
	from, to := args[0], args[1]
	device := filepath.Base(filepath.Clean(from))
	if !regexp.MustCompile(`^[A-Za-z0-9._-]{6,64}$`).MatchString(device) || strings.HasPrefix(device, ".") {
		return failure{exitWrongUse, "the first folder must be named after the TV's device ID"}
	}
	author, err := os.ReadFile(filepath.Join(from, authorFile))
	if err != nil {
		return err
	}
	password, err := os.ReadFile(filepath.Join(from, passwordFile))
	if err != nil {
		return err
	}
	block, _ := pem.Decode(partnerCA)
	ca, err := x509.ParseCertificate(block.Bytes)
	if err != nil {
		return err
	}
	who, err := signIn()
	if err != nil {
		return err
	}
	fmt.Println("Signed in. Asking Samsung for the certificate.")
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return err
	}
	request, err := signingRequest(key, who.Email, device)
	if err != nil {
		return err
	}
	profile, err := ask("/apis/v1/distributors", who, request)
	if err != nil {
		return err
	}
	answer, err := ask("/apis/v3/distributors", who, request)
	if err != nil {
		return err
	}
	given, err := readCertificate(answer)
	if err != nil {
		return failure{exitNoneGiven, "Samsung's answer holds no certificate: " + short(answer)}
	}
	if err := check(given, ca, key.Public()); err != nil {
		return err
	}
	set, err := pkcs12.Modern.Encode(key, &x509.Certificate{Raw: given.Raw}, []*x509.Certificate{ca}, strings.TrimSpace(string(password)))
	if err != nil {
		return err
	}
	if err := os.MkdirAll(to, 0o700); err != nil {
		return err
	}
	// The distributor certificate goes last, because its presence means that the set is complete.
	for _, file := range []struct {
		name string
		data []byte
	}{{authorFile, author}, {passwordFile, password}, {profileFile, profile}, {distributorFile, set}} {
		if err := write(filepath.Join(to, file.name), file.data); err != nil {
			return err
		}
	}
	fmt.Println("Partner certificate saved for TV " + device + ".")
	return nil
}

func write(path string, data []byte) error {
	if err := os.WriteFile(path+".new", data, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".new", path)
}

// signIn opens Samsung's page and waits until the browser brings the token back.
func signIn() (account, error) {
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return account{}, err
	}
	state := base64.RawURLEncoding.EncodeToString(secret)
	answers := make(chan account, 1)
	server := &http.Server{
		Handler:           answerPage(state, answers),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       20 * time.Second,
	}
	first, err := net.Listen("tcp", "127.0.0.1:"+callbackPort)
	if err != nil {
		return account{}, fmt.Errorf("another sign-in is still waiting on this Mac: %w", err)
	}
	go server.Serve(first)
	// Some browsers try this address first. The one above is enough for all of them.
	if second, err := net.Listen("tcp", "[::1]:"+callbackPort); err == nil {
		go server.Serve(second)
	}
	defer func() {
		// Lets the last page reach the browser.
		soon, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = server.Shutdown(soon)
	}()
	page := signInPage + "?locale=&clientId=" + clientID + "&redirect_uri=" + url.QueryEscape(callback) +
		"&state=" + state + "&tokenType=TOKEN"
	fmt.Println("Opening Samsung sign-in in your browser...\n  " + page)
	if err := open(page); err != nil {
		fmt.Println("The browser didn't open by itself. Copy the link above into it.")
	}
	select {
	case who := <-answers:
		return who, nil
	case <-time.After(signInTime):
		return account{}, failure{exitNoSignIn, "Samsung sign-in did not complete."}
	}
}

func open(page string) error {
	command := "xdg-open"
	if runtime.GOOS == "darwin" {
		command = "/usr/bin/open"
	}
	return exec.Command(command, page).Run()
}

func answerPage(state string, answers chan<- account) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != callbackPath {
			http.NotFound(w, r)
			return
		}
		// Most accounts post the answer as a form, some get it in the address.
		body, err := io.ReadAll(io.LimitReader(r.Body, maxAnswer+1))
		form, _ := url.ParseQuery(string(body))
		if form.Get("code") == "" {
			form = r.URL.Query()
		}
		var who account
		ok := err == nil && len(body) <= maxAnswer &&
			subtle.ConstantTimeCompare([]byte(form.Get("state")), []byte(state)) == 1 &&
			json.Unmarshal([]byte(form.Get("code")), &who) == nil &&
			strings.TrimSpace(who.Token) != "" && strings.TrimSpace(who.User) != ""
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Connection", "close")
		if !ok {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, "Sign-in failed. Close this tab and try again.")
			return
		}
		// A token has no spaces, so one stands for a plus sign that was not escaped.
		who.Token = strings.ReplaceAll(who.Token, " ", "+")
		fmt.Fprint(w, "<h2 style='font-family:sans-serif'>Signed in. You can close this tab.</h2>")
		select {
		case answers <- who:
		default:
		}
	})
}

// signingRequest names the TV that the certificate is for. Samsung expects these exact fields.
func signingRequest(key crypto.Signer, email, device string) ([]byte, error) {
	name := pkix.RDNSequence{{{Type: asn1.ObjectIdentifier{2, 5, 4, 3}, Value: text(asn1.TagUTF8String, "TizenSDK")}}}
	if email != "" {
		mail := asn1.ObjectIdentifier{1, 2, 840, 113549, 1, 9, 1}
		name = append(name, pkix.RelativeDistinguishedNameSET{{Type: mail, Value: text(asn1.TagIA5String, email)}})
	}
	subject, err := asn1.Marshal(name)
	if err != nil {
		return nil, err
	}
	// Written out by hand, because a parsed address would come out in lowercase.
	const addressTag = 6
	names, err := asn1.Marshal([]asn1.RawValue{
		{Class: asn1.ClassContextSpecific, Tag: addressTag, Bytes: []byte("URN:tizen:packageid=")},
		{Class: asn1.ClassContextSpecific, Tag: addressTag, Bytes: []byte("URN:tizen:deviceid=" + device)},
	})
	if err != nil {
		return nil, err
	}
	request, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{
		RawSubject:         subject,
		SignatureAlgorithm: x509.SHA256WithRSA,
		ExtraExtensions:    []pkix.Extension{{Id: asn1.ObjectIdentifier{2, 5, 29, 17}, Value: names}},
	}, key)
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE REQUEST", Bytes: request}), nil
}

func text(tag int, value string) asn1.RawValue {
	return asn1.RawValue{Tag: tag, Bytes: []byte(value)}
}

func ask(path string, who account, request []byte) ([]byte, error) {
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	for _, field := range [][2]string{
		{"access_token", who.Token}, {"user_id", who.User}, {"platform", "VD"},
		// In lowercase. Samsung treats anything else as a request for an ordinary certificate.
		{"privilege_level", "partner"}, {"developer_type", "Individual"},
	} {
		if err := form.WriteField(field[0], field[1]); err != nil {
			return nil, err
		}
	}
	file, err := form.CreateFormFile("csr", "distributor.csr")
	if err != nil {
		return nil, err
	}
	if _, err := file.Write(request); err != nil {
		return nil, err
	}
	if err := form.Close(); err != nil {
		return nil, err
	}
	post, err := http.NewRequest(http.MethodPost, certificate+path, &body)
	if err != nil {
		return nil, err
	}
	post.Header.Set("Content-Type", form.FormDataContentType())
	post.Header.Set("User-Agent", "") // sends none, like the other tools
	response, err := client().Do(post)
	if err != nil {
		return nil, fmt.Errorf("Samsung's certificate server can't be reached: %w", err)
	}
	defer response.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(response.Body, maxCertificate))
	if err != nil {
		return nil, fmt.Errorf("Samsung's certificate server broke off: %w", err)
	}
	if response.StatusCode != http.StatusOK {
		return nil, failure{exitNoneGiven, fmt.Sprintf("Samsung refused: %d %s", response.StatusCode, short(answer))}
	}
	return answer, nil
}

func short(answer []byte) string {
	return fmt.Sprintf("%.200q", strings.Join(strings.Fields(string(answer)), " "))
}

// client accepts everything that current browsers and Python do, so that an older server is no problem.
func client() *http.Client {
	settings := &tls.Config{
		MinVersion:       tls.VersionTLS12,
		CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384, tls.CurveP521},
	}
	for _, suite := range tls.CipherSuites() {
		settings.CipherSuites = append(settings.CipherSuites, suite.ID)
	}
	settings.CipherSuites = append(settings.CipherSuites,
		tls.TLS_RSA_WITH_AES_256_GCM_SHA384, tls.TLS_RSA_WITH_AES_128_GCM_SHA256,
		tls.TLS_RSA_WITH_AES_256_CBC_SHA, tls.TLS_RSA_WITH_AES_128_CBC_SHA)
	return &http.Client{
		Timeout: requestTime,
		Transport: &http.Transport{
			Proxy:              http.ProxyFromEnvironment,
			TLSClientConfig:    settings,
			DisableCompression: true,
			DisableKeepAlives:  true,
		},
	}
}

// issued is what matters here in a certificate. Go's own reader is stricter than a TV about the rest, and a
// detail that nobody looks at should not get in the way.
type issued struct {
	Raw  asn1.RawContent
	Body struct {
		Raw        asn1.RawContent
		Version    int `asn1:"optional,explicit,default:0,tag:0"`
		Serial     asn1.RawValue
		Algorithm  pkix.AlgorithmIdentifier
		Issuer     asn1.RawValue
		Valid      asn1.RawValue
		Subject    asn1.RawValue
		Key        asn1.RawValue
		IssuerID   asn1.BitString   `asn1:"optional,tag:1"`
		SubjectID  asn1.BitString   `asn1:"optional,tag:2"`
		Extensions []pkix.Extension `asn1:"omitempty,optional,explicit,tag:3"`
	}
	Algorithm pkix.AlgorithmIdentifier
	Signature asn1.BitString
}

var hashes = map[string]crypto.Hash{
	"1.2.840.113549.1.1.5":  crypto.SHA1,
	"1.2.840.113549.1.1.11": crypto.SHA256,
	"1.2.840.113549.1.1.12": crypto.SHA384,
	"1.2.840.113549.1.1.13": crypto.SHA512,
}

func readCertificate(data []byte) (*issued, error) {
	if block, _ := pem.Decode(data); block != nil {
		data = block.Bytes
	}
	var given issued
	rest, err := asn1.Unmarshal(data, &given)
	if err == nil && len(bytes.TrimSpace(rest)) > 0 {
		err = errors.New("something follows it")
	}
	return &given, err
}

// check makes sure that this is what was asked for, before anything is saved.
func check(given *issued, ca *x509.Certificate, key crypto.PublicKey) error {
	own, err := x509.MarshalPKIXPublicKey(key)
	if err != nil {
		return err
	}
	if !bytes.Equal(given.Body.Key.FullBytes, own) {
		return failure{exitNoneGiven, "Samsung's certificate belongs to another request"}
	}
	if !bytes.Equal(given.Body.Issuer.FullBytes, ca.RawSubject) {
		var issuer pkix.RDNSequence
		var name pkix.Name
		if _, err := asn1.Unmarshal(given.Body.Issuer.FullBytes, &issuer); err == nil {
			name.FillFromRDNSequence(&issuer)
		}
		return failure{exitNoneGiven, "Samsung gave another kind of certificate, from " + name.CommonName}
	}
	hash, known := hashes[given.Algorithm.Algorithm.String()]
	authority, isRSA := ca.PublicKey.(*rsa.PublicKey)
	if !known || !isRSA {
		return failure{exitNoneGiven, "Samsung's certificate is signed in an unknown way"}
	}
	sum := hash.New()
	sum.Write(given.Body.Raw)
	if err := rsa.VerifyPKCS1v15(authority, hash, sum.Sum(nil), given.Signature.RightAlign()); err != nil {
		return failure{exitNoneGiven, "Samsung's certificate doesn't match its authority"}
	}
	return nil
}
