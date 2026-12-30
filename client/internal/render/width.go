package render

import "github.com/mattn/go-runewidth"

// Text width, not byte or rune count: a CJK glyph occupies two terminal cells,
// so a table padded by rune count would shear. East Asian ambiguous characters
// are measured as one cell, which is what a terminal in a CJK locale does.

// StringWidth is the number of terminal cells text occupies.
func StringWidth(text string) int { return runewidth.StringWidth(text) }

// PadRight appends spaces until text occupies width cells. Text that is already
// wide enough is returned unchanged, so a caller never truncates on its own.
func PadRight(text string, width int) string {
	padding := width - StringWidth(text)
	if padding <= 0 {
		return text
	}
	return text + spaces(padding)
}

func spaces(count int) string {
	if count <= 0 {
		return ""
	}
	buffer := make([]byte, count)
	for index := range buffer {
		buffer[index] = ' '
	}
	return string(buffer)
}
