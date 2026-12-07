#[derive(Default)]
pub(crate) struct Lines {
    bytes: Vec<u8>,
}

impl Lines {
    pub(crate) fn push(&mut self, bytes: &[u8]) {
        self.bytes.extend_from_slice(bytes);
    }

    pub(crate) fn next(&mut self) -> Option<String> {
        loop {
            let end = self.bytes.iter().position(|byte| *byte == b'\n')?;
            let mut line: Vec<u8> = self.bytes.drain(..=end).collect();
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            let line = String::from_utf8_lossy(&line).into_owned();
            if !line.chars().all(js_whitespace) {
                return Some(line);
            }
        }
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

// String.prototype.trim uses ECMAScript WhiteSpace + LineTerminator, which
// includes BOM but excludes NEL (Rust's is_whitespace does the reverse).
pub(crate) fn js_whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | '\u{0020}' | '\u{00a0}' | '\u{1680}' |
        '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' |
        '\u{205f}' | '\u{3000}' | '\u{feff}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blank_lines_use_javascript_whitespace_rules() {
        let mut lines = Lines::default();
        lines.push("\u{feff}\u{a0}\n\u{85}\n".as_bytes());
        assert_eq!(lines.next().as_deref(), Some("\u{85}"));
        assert!(lines.is_empty());
    }

    #[test]
    fn frames_crlf_and_skips_blanks_without_altering_text() {
        let mut lines = Lines::default();
        lines.push(b"\n \r\n  original text \r\nnext\npartial");
        assert_eq!(lines.next().as_deref(), Some("  original text "));
        assert_eq!(lines.next().as_deref(), Some("next"));
        assert_eq!(lines.next(), None);
        assert!(!lines.is_empty());
    }

    #[test]
    fn preserves_utf8_split_between_reads_and_unlimited_lines() {
        let mut lines = Lines::default();
        lines.push(&[0xed, 0x95]);
        assert_eq!(lines.next(), None);
        lines.push(&[0x9c, b'\n']);
        assert_eq!(lines.next().as_deref(), Some("한"));
        let large = "x".repeat(1024 * 1024);
        lines.push(large.as_bytes());
        lines.push(b"\n");
        assert_eq!(lines.next(), Some(large));
        assert!(lines.is_empty());
    }

    #[test]
    fn unread_bytes_prevent_handover_even_without_a_complete_line() {
        let mut lines = Lines::default();
        lines.push(b"request\n\xe2");
        assert_eq!(lines.next().as_deref(), Some("request"));
        assert!(!lines.is_empty());
    }
}
