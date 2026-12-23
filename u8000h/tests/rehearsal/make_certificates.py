# make_certificates.py HOME DEVICE_ID: throwaway certificates in the places where the installer and the setup file keep
# them. They look like Samsung's to the code that reads them, and are worth nothing on a real TV.
# Prints the fingerprint of the author certificate, which an update must not change.
import datetime, pathlib, sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID

PASSWORD = "rehearsal"
KEY_BITS = 2048
VALID = datetime.timedelta(days=30)
home, device = pathlib.Path(sys.argv[1]), sys.argv[2]


def name(text):
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, text)])


def issue(subject, issuer=None, extensions=()):
    """A key with its certificate, signed by `issuer` or by itself."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=KEY_BITS)
    signer, by = issuer or (key, None)
    now = datetime.datetime.now(datetime.timezone.utc)
    builder = (
        x509.CertificateBuilder()
        .subject_name(name(subject))
        .issuer_name(by.subject if by else name(subject))
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - VALID)
        .not_valid_after(now + VALID)
    )
    for extension in extensions:
        builder = builder.add_extension(extension, critical=False)
    return key, builder.sign(signer, hashes.SHA256())


def authority(subject):
    """Under a root of its own, as Samsung's are. The installer leaves out certificates that sign themselves."""
    is_ca = [x509.BasicConstraints(ca=True, path_length=None)]
    return issue(subject, issue(subject + " root", extensions=is_ca), is_ca)


def pack(role, own, above):
    key, certificate = own
    protect = serialization.BestAvailableEncryption(PASSWORD.encode())
    return pkcs12.serialize_key_and_certificates(role.encode(), key, certificate, [above[1]], protect)


def save(folder, level, author):
    ca = authority(f"Rehearsal {level} CA")
    urns = [x509.UniformResourceIdentifier(u) for u in ("URN:tizen:packageid=", f"URN:tizen:deviceid={device}")]
    distributor = issue("Rehearsal distributor", ca, [x509.SubjectAlternativeName(urns)])
    folder.mkdir(parents=True)
    (folder / "author.p12").write_bytes(author)
    (folder / "distributor.p12").write_bytes(pack("distributor", distributor, ca))
    (folder / "password.txt").write_text(PASSWORD)
    (folder / "device-profile.xml").write_text(f"<profile>URN:tizen:deviceid={device} {level.lower()}</profile>")


author_ca = authority("Rehearsal author CA")
author = issue("Rehearsal author", author_ca)
author_file = pack("author", author, author_ca)  # the same in both places, which is how the setup file knows them
config = home / ".config/aerotizen"
save(config / "certs" / device, "Public", author_file)
save(config / "partner/.config/aerotizen/certs" / device, "Partner", author_file)
print(author[1].fingerprint(hashes.SHA256()).hex())
