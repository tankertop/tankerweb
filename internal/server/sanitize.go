package server

import "strings"

// Everything in this file exists because logs, environment variables, file
// listings and file contents are *container-controlled bytes*. The TUI had to
// strip them to stop a hostile container repainting the terminal or smuggling an
// OSC 52 clipboard-write past the user. A browser is not a terminal, but the
// same bytes are still hostile: escape sequences render as mojibake, embedded
// NULs and C1 bytes confuse the DOM, and a lone \r can overwrite a log line in a
// <pre>. The frontend never uses innerHTML for this content, so this is
// defence in depth, not the only defence.

// sanitize strips ANSI escape sequences and control characters, preserving only
// newline and tab.
func sanitize(s string) string {
	if s == "" {
		return s
	}
	var b strings.Builder
	b.Grow(len(s))

	r := []rune(s)
	for i := 0; i < len(r); i++ {
		c := r[i]

		if c == 0x1b { // ESC — skip the whole sequence
			i = skipEscape(r, i)
			continue
		}
		switch {
		case c == '\n' || c == '\t':
			b.WriteRune(c)
		case c == '\r':
			// A bare CR would let a container overwrite the line before it.
			// Drop it; a CRLF therefore still ends as a single newline.
		case c < 0x20: // other C0
		case c == 0x7f: // DEL
		case c >= 0x80 && c <= 0x9f: // C1 — includes the 8-bit CSI/OSC introducers
		default:
			b.WriteRune(c)
		}
	}
	return b.String()
}

// skipEscape returns the index of the last rune of the escape sequence starting
// at i, so the caller's loop increment lands past it.
func skipEscape(r []rune, i int) int {
	// i points at ESC.
	if i+1 >= len(r) {
		return i
	}
	switch r[i+1] {
	case '[': // CSI: ESC [ params… final-byte in @-~
		j := i + 2
		for j < len(r) && !(r[j] >= 0x40 && r[j] <= 0x7e) {
			j++
		}
		return j
	case ']': // OSC: ESC ] … terminated by BEL or ST (ESC \). This is the
		// pastejacking vector — OSC 52 writes the user's clipboard.
		j := i + 2
		for j < len(r) {
			if r[j] == 0x07 { // BEL
				return j
			}
			if r[j] == 0x1b && j+1 < len(r) && r[j+1] == '\\' { // ST
				return j + 1
			}
			j++
		}
		return len(r) - 1
	case 'P', 'X', '^', '_': // DCS / SOS / PM / APC — all run to ST
		j := i + 2
		for j < len(r) {
			if r[j] == 0x1b && j+1 < len(r) && r[j+1] == '\\' {
				return j + 1
			}
			j++
		}
		return len(r) - 1
	default:
		// Two-character escape (ESC c, ESC =, …).
		return i + 1
	}
}
