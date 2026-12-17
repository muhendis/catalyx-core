//! Kubernetes resource quantities, as far as the workspaces need them: CPU in millicores
//! ("500m", "2", "1.5") and sizes in bytes ("512Mi", "8Gi", "1G", "100").

/// CPU in millicores.
pub fn cpu_milli(q: &str) -> Option<u64> {
    let q = q.trim();
    if let Some(m) = q.strip_suffix('m') {
        return m.parse().ok();
    }
    let v: f64 = q.parse().ok()?;
    (v >= 0.0 && v.is_finite()).then(|| (v * 1000.0).round() as u64)
}

/// A size in bytes.
pub fn bytes(q: &str) -> Option<u64> {
    let q = q.trim();
    const UNITS: [(&str, u64); 12] = [
        ("Ki", 1 << 10),
        ("Mi", 1 << 20),
        ("Gi", 1 << 30),
        ("Ti", 1 << 40),
        ("Pi", 1 << 50),
        ("Ei", 1 << 60),
        ("k", 1_000),
        ("M", 1_000_000),
        ("G", 1_000_000_000),
        ("T", 1_000_000_000_000),
        ("P", 1_000_000_000_000_000),
        ("E", 1_000_000_000_000_000_000),
    ];
    for (suffix, mult) in UNITS {
        if let Some(n) = q.strip_suffix(suffix) {
            let v: f64 = n.parse().ok()?;
            return (v >= 0.0 && v.is_finite()).then(|| (v * mult as f64).round() as u64);
        }
    }
    let v: f64 = q.parse().ok()?;
    (v >= 0.0 && v.is_finite()).then(|| v.round() as u64)
}

/// A CPU amount written back the way people read it: "500m", "2".
pub fn cpu_string(milli: u64) -> String {
    if milli % 1000 == 0 { (milli / 1000).to_string() } else { format!("{milli}m") }
}

/// A size written back in the largest binary unit that divides it: "8Gi", "512Mi".
pub fn bytes_string(b: u64) -> String {
    for (suffix, mult) in [("Ti", 1u64 << 40), ("Gi", 1 << 30), ("Mi", 1 << 20), ("Ki", 1 << 10)] {
        if b >= mult && b % mult == 0 {
            return format!("{}{suffix}", b / mult);
        }
    }
    b.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cpu() {
        assert_eq!(cpu_milli("500m"), Some(500));
        assert_eq!(cpu_milli("2"), Some(2000));
        assert_eq!(cpu_milli("0.5"), Some(500));
        assert_eq!(cpu_milli("x"), None);
        assert_eq!(cpu_milli("-1"), None);
        assert_eq!(cpu_string(2000), "2");
        assert_eq!(cpu_string(1500), "1500m");
    }

    #[test]
    fn sizes() {
        assert_eq!(bytes("8Gi"), Some(8 << 30));
        assert_eq!(bytes("512Mi"), Some(512 << 20));
        assert_eq!(bytes("1G"), Some(1_000_000_000));
        assert_eq!(bytes("100"), Some(100));
        assert_eq!(bytes("1.5Gi"), Some(3 << 29));
        assert_eq!(bytes("8 GB"), None);
        assert_eq!(bytes_string(8 << 30), "8Gi");
        assert_eq!(bytes_string(512 << 20), "512Mi");
    }
}
