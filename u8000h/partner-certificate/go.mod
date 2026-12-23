module partner-certificate

go 1.26.0

require software.sslmate.com/src/go-pkcs12 v0.0.0

require golang.org/x/crypto v0.11.0 // indirect

// build.sh gets both from GitHub.
replace software.sslmate.com/src/go-pkcs12 => ../../build/u8000h/deps/go-pkcs12

replace golang.org/x/crypto => ../../build/u8000h/deps/crypto
