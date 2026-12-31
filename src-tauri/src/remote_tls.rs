//! Ephemeral self-signed TLS certificate generation for the LAN remote console.
//!
//! Uses `ring` (already in the dependency graph via `rustls`/`reqwest`) and a
//! small DER encoder so HTTPS works identically on Windows, macOS, and Linux
//! without shelling out to `openssl`, saving private keys to disk, or adding
//! new crates.

use ring::digest::{digest, SHA256};
use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_ASN1_SIGNING};
use rustls::ServerConfig;
use rustls_pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const OID_ECDSA_WITH_SHA256: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x04, 0x03, 0x02];
const OID_EC_PUBLIC_KEY: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01];
const OID_SECP256R1: &[u8] = &[0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07];
const OID_COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
const OID_SUBJECT_KEY_ID: &[u8] = &[0x55, 0x1D, 0x0E];
const OID_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x0F];
const OID_SUBJECT_ALT_NAME: &[u8] = &[0x55, 0x1D, 0x11];
const OID_BASIC_CONSTRAINTS: &[u8] = &[0x55, 0x1D, 0x13];
const OID_EXT_KEY_USAGE: &[u8] = &[0x55, 0x1D, 0x25];
const OID_SERVER_AUTH: &[u8] = &[0x2B, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01];

const CERT_BACKDATE_SECS: i64 = 24 * 60 * 60;
const CERT_VALIDITY_SECS: i64 = 30 * 24 * 60 * 60;

pub struct GeneratedTls {
    pub config: Arc<ServerConfig>,
    pub fingerprint_sha256: String,
    #[cfg(test)]
    pub cert_der: Vec<u8>,
}

fn der_len(len: usize) -> Vec<u8> {
    if len < 0x80 {
        vec![len as u8]
    } else if len <= 0xFF {
        vec![0x81, len as u8]
    } else if len <= 0xFFFF {
        vec![0x82, (len >> 8) as u8, len as u8]
    } else {
        vec![0x83, (len >> 16) as u8, (len >> 8) as u8, len as u8]
    }
}

fn der_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + 4 + content.len());
    out.push(tag);
    out.extend_from_slice(&der_len(content.len()));
    out.extend_from_slice(content);
    out
}

fn der_seq(items: &[Vec<u8>]) -> Vec<u8> {
    let total: usize = items.iter().map(Vec::len).sum();
    let mut content = Vec::with_capacity(total);
    for item in items {
        content.extend_from_slice(item);
    }
    der_tlv(0x30, &content)
}

fn der_set(items: &[Vec<u8>]) -> Vec<u8> {
    let total: usize = items.iter().map(Vec::len).sum();
    let mut content = Vec::with_capacity(total);
    for item in items {
        content.extend_from_slice(item);
    }
    der_tlv(0x31, &content)
}

fn der_oid(body: &[u8]) -> Vec<u8> {
    der_tlv(0x06, body)
}

fn der_utf8(s: &str) -> Vec<u8> {
    der_tlv(0x0C, s.as_bytes())
}

fn der_octet_string(bytes: &[u8]) -> Vec<u8> {
    der_tlv(0x04, bytes)
}

fn der_bool(val: bool) -> Vec<u8> {
    der_tlv(0x01, &[if val { 0xFF } else { 0x00 }])
}

fn der_integer(bytes: &[u8]) -> Vec<u8> {
    let start = bytes
        .iter()
        .position(|&b| b != 0)
        .unwrap_or(bytes.len().saturating_sub(1));
    let trimmed = &bytes[start..];
    let mut content = Vec::with_capacity(trimmed.len() + 1);
    if trimmed.is_empty() {
        content.push(0);
    } else {
        if trimmed[0] & 0x80 != 0 {
            content.push(0);
        }
        content.extend_from_slice(trimmed);
    }
    der_tlv(0x02, &content)
}

fn der_bit_string(bytes: &[u8], unused_bits: u8) -> Vec<u8> {
    let mut content = Vec::with_capacity(bytes.len() + 1);
    content.push(unused_bits);
    content.extend_from_slice(bytes);
    der_tlv(0x03, &content)
}

fn der_explicit(tag_num: u8, inner: &[u8]) -> Vec<u8> {
    der_tlv(0xA0 | tag_num, inner)
}

fn der_implicit(tag_num: u8, content: &[u8]) -> Vec<u8> {
    der_tlv(0x80 | tag_num, content)
}

fn der_extension(oid: &[u8], critical: bool, value_der: &[u8]) -> Vec<u8> {
    let mut fields = Vec::with_capacity(3);
    fields.push(der_oid(oid));
    if critical {
        fields.push(der_bool(true));
    }
    fields.push(der_octet_string(value_der));
    der_seq(&fields)
}

/// Howard Hinnant's `civil_from_days`: converts days since 1970-01-01 to `(Y, M, D)`.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y, m as u32, d as u32)
}

fn der_x509_time(unix_secs: i64) -> Vec<u8> {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let second = secs_of_day % 60;
    if (1950..=2049).contains(&year) {
        let yy = year % 100;
        let text = format!("{yy:02}{month:02}{day:02}{hour:02}{minute:02}{second:02}Z");
        der_tlv(0x17, text.as_bytes())
    } else {
        let text = format!("{year:04}{month:02}{day:02}{hour:02}{minute:02}{second:02}Z");
        der_tlv(0x18, text.as_bytes())
    }
}

pub fn format_sha256_fingerprint(der_bytes: &[u8]) -> String {
    let hash = digest(&SHA256, der_bytes);
    hash.as_ref()
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn build_self_signed_cert_and_key(
    ips: &[IpAddr],
    dns_names: &[&str],
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let rng = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, &rng)
        .map_err(|_| "Could not generate TLS private key.".to_string())?;
    let key_pair = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_ASN1_SIGNING, pkcs8.as_ref(), &rng)
        .map_err(|_| "Could not parse generated TLS private key.".to_string())?;

    let mut serial = [0u8; 16];
    rng.fill(&mut serial)
        .map_err(|_| "Could not generate TLS certificate serial.".to_string())?;
    serial[0] &= 0x7F;
    if serial.iter().all(|&b| b == 0) {
        serial[15] = 1;
    }

    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| format!("System clock error: {e}"))?
        .as_secs() as i64;
    let not_before = now_secs - CERT_BACKDATE_SECS;
    let not_after = now_secs + CERT_VALIDITY_SECS;

    let sig_alg = der_seq(&[der_oid(OID_ECDSA_WITH_SHA256)]);
    let name = der_seq(&[der_set(&[der_seq(&[
        der_oid(OID_COMMON_NAME),
        der_utf8("NexusAgent Remote"),
    ])])]);
    let validity = der_seq(&[der_x509_time(not_before), der_x509_time(not_after)]);
    let pub_key_bytes = key_pair.public_key().as_ref();
    let spki = der_seq(&[
        der_seq(&[der_oid(OID_EC_PUBLIC_KEY), der_oid(OID_SECP256R1)]),
        der_bit_string(pub_key_bytes, 0),
    ]);

    let basic_constraints = der_extension(OID_BASIC_CONSTRAINTS, true, &der_seq(&[]));
    // KeyUsage: digitalSignature (bit 0).
    let key_usage = der_extension(OID_KEY_USAGE, true, &der_bit_string(&[0x80], 7));
    let ext_key_usage = der_extension(
        OID_EXT_KEY_USAGE,
        false,
        &der_seq(&[der_oid(OID_SERVER_AUTH)]),
    );

    let mut san_entries = Vec::with_capacity(ips.len() + dns_names.len());
    for ip in ips {
        match ip {
            IpAddr::V4(v4) => san_entries.push(der_implicit(7, &v4.octets())),
            IpAddr::V6(v6) => san_entries.push(der_implicit(7, &v6.octets())),
        }
    }
    for dns in dns_names {
        san_entries.push(der_implicit(2, dns.as_bytes()));
    }
    let san = der_extension(OID_SUBJECT_ALT_NAME, false, &der_seq(&san_entries));

    let ski_hash = digest(&SHA256, pub_key_bytes);
    let ski = der_extension(
        OID_SUBJECT_KEY_ID,
        false,
        &der_octet_string(&ski_hash.as_ref()[..20]),
    );

    let extensions = der_explicit(
        3,
        &der_seq(&[basic_constraints, key_usage, ext_key_usage, san, ski]),
    );
    let tbs = der_seq(&[
        der_explicit(0, &der_integer(&[2])),
        der_integer(&serial),
        sig_alg.clone(),
        name.clone(),
        validity,
        name,
        spki,
        extensions,
    ]);

    let signature = key_pair
        .sign(&rng, &tbs)
        .map_err(|_| "Could not sign TLS certificate.".to_string())?;
    let cert_der = der_seq(&[tbs, sig_alg, der_bit_string(signature.as_ref(), 0)]);
    Ok((cert_der, pkcs8.as_ref().to_vec()))
}

/// Returns the `ring`-backed rustls provider already present in `Cargo.lock`,
/// avoiding `aws-lc-rs` (which requires extra native build tooling).
#[allow(deprecated)]
pub(crate) fn crypto_provider() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

pub fn generate_self_signed_tls(ips: &[IpAddr]) -> Result<GeneratedTls, String> {
    let (cert_der, key_der) = build_self_signed_cert_and_key(ips, &["localhost"])?;
    let fingerprint_sha256 = format_sha256_fingerprint(&cert_der);
    let mut config = ServerConfig::builder_with_provider(crypto_provider())
        .with_safe_default_protocol_versions()
        .map_err(|e| format!("Could not configure TLS versions: {e}"))?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(cert_der.clone())],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_der)),
        )
        .map_err(|e| format!("Could not configure TLS certificate: {e}"))?;
    config.alpn_protocols = vec![b"http/1.1".to_vec()];
    Ok(GeneratedTls {
        config: Arc::new(config),
        fingerprint_sha256,
        #[cfg(test)]
        cert_der,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn converts_unix_days_to_calendar_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(10_957), (2000, 1, 1));
        assert_eq!(civil_from_days(11_016), (2000, 2, 29));
        assert_eq!(civil_from_days(20_818), (2026, 12, 31));
        assert_eq!(
            der_x509_time(0),
            [
                0x17, 13, b'7', b'0', b'0', b'1', b'0', b'1', b'0', b'0', b'0', b'0', b'0', b'0',
                b'Z'
            ]
        );
    }

    #[test]
    fn generates_valid_fingerprint_and_tls_config() {
        let ips = [IpAddr::V4(Ipv4Addr::LOCALHOST)];
        let tls = generate_self_signed_tls(&ips).expect("self-signed TLS cert generates");
        // SHA-256 fingerprint is 32 hex pairs separated by 31 colons = 95 chars.
        assert_eq!(tls.fingerprint_sha256.len(), 95);
        assert_eq!(tls.fingerprint_sha256.split(':').count(), 32);
        assert!(tls
            .fingerprint_sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b':'));
    }
}
