// Package render turns a server display document into text.
//
// The server decides both what to show and how: every cell, value and paragraph
// is already a formatted string, so this package only lays out the four block
// shapes and never interprets a business field. Markdown is written as it
// arrived; a table is aligned by terminal cell width, because a CJK glyph takes
// two cells and padding by rune count would shear the columns.
//
// Everything written here passes through `cleanText`/`cleanCell` first: chat
// titles and memo summaries are user-controlled, and a terminal escape sequence
// in one of them would otherwise be handed to the administrator's terminal.
package render

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// Block is one display block. Only the field its format names is read.
type Block struct {
	Format   string     `json:"format"`
	Title    string     `json:"title"`
	Text     string     `json:"text"`
	Columns  []string   `json:"columns"`
	Rows     [][]string `json:"rows"`
	Items    []Item     `json:"items"`
	Markdown string     `json:"markdown"`
	// Raw is the block's own JSON, kept only for a format this client does not
	// know, so the answer is shown instead of dropped.
	Raw json.RawMessage `json:"-"`
}

// UnmarshalJSON keeps the original bytes of a block whose format this client
// does not understand; the parsed fields would lose the ones it did not model.
func (b *Block) UnmarshalJSON(data []byte) error {
	type plain Block
	var parsed plain
	if err := json.Unmarshal(data, &parsed); err != nil {
		return err
	}
	*b = Block(parsed)
	switch parsed.Format {
	case "text", "table", "key-value", "markdown":
	default:
		b.Raw = append(json.RawMessage(nil), data...)
	}
	return nil
}

// Item is one key-value pair.
type Item struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// Document is a whole display answer.
type Document struct {
	Blocks []Block `json:"blocks"`
}

// ParseDocument decodes a display answer. A body that is not one is an error,
// which the caller reports rather than rendering as nothing.
func ParseDocument(payload []byte) (Document, error) {
	var document Document
	if err := json.Unmarshal(payload, &document); err != nil {
		return Document{}, fmt.Errorf("the display answer is not a display document")
	}
	// `{"blocks":[]}` is a display document with nothing in it; a body without the
	// key at all is the route's ordinary JSON, and the caller falls back to it.
	if document.Blocks == nil {
		return Document{}, fmt.Errorf("the display answer carries no blocks")
	}
	return document, nil
}

// WriteDocument lays out every block. Blocks are separated by a blank line, so
// a page note above a table reads as a caption and not as another row.
func WriteDocument(writer io.Writer, document Document) {
	for index, block := range document.Blocks {
		if index > 0 {
			_, _ = io.WriteString(writer, "\n")
		}
		writeBlock(writer, block)
	}
}

// RenderDocument is WriteDocument into a string, for a caller that redacts the
// finished text before printing it.
func RenderDocument(document Document) string {
	var builder strings.Builder
	WriteDocument(&builder, document)
	return builder.String()
}

func writeBlock(writer io.Writer, block Block) {
	if block.Title != "" {
		_, _ = io.WriteString(writer, cleanCell(block.Title)+"\n")
	}
	switch block.Format {
	case "text":
		if block.Text != "" {
			_, _ = io.WriteString(writer, cleanText(block.Text)+"\n")
		}
	case "table":
		writeTable(writer, block.Columns, block.Rows)
	case "key-value":
		writeKeyValue(writer, block.Items)
	case "markdown":
		if block.Markdown != "" {
			text := cleanText(block.Markdown)
			_, _ = io.WriteString(writer, text)
			if !strings.HasSuffix(text, "\n") {
				_, _ = io.WriteString(writer, "\n")
			}
		}
	default:
		// A format added later is shown as it arrived rather than dropped: the
		// client is older than the server's display vocabulary.
		if len(block.Raw) == 0 {
			return
		}
		_, _ = io.WriteString(writer, cleanCell(string(block.Raw))+"\n")
	}
}

// columnGap is the space between two columns. Two cells keeps the header
// readable without doubling the width of a narrow terminal.
const columnGap = 2

func writeTable(writer io.Writer, columns []string, rows [][]string) {
	cleaned := make([]string, len(columns))
	for index, column := range columns {
		cleaned[index] = cleanCell(column)
	}
	cleanRows := make([][]string, len(rows))
	for index, row := range rows {
		cleanRows[index] = make([]string, len(row))
		for cell, value := range row {
			cleanRows[index][cell] = cleanCell(value)
		}
	}
	widths := make([]int, len(cleaned))
	for index, column := range cleaned {
		widths[index] = StringWidth(column)
	}
	for _, row := range cleanRows {
		for index := range cleaned {
			if index < len(row) {
				if width := StringWidth(row[index]); width > widths[index] {
					widths[index] = width
				}
			}
		}
	}
	writeRow(writer, cleaned, widths)
	dashes := make([]string, len(cleaned))
	for index, width := range widths {
		dashes[index] = strings.Repeat("-", width)
	}
	writeRow(writer, dashes, widths)
	for _, row := range cleanRows {
		writeRow(writer, row, widths)
	}
}

// writeRow pads every cell but the last: trailing spaces would be invisible and
// would make a cut-and-paste of a row carry them.
func writeRow(writer io.Writer, cells []string, widths []int) {
	var builder strings.Builder
	for index, width := range widths {
		cell := ""
		if index < len(cells) {
			cell = cells[index]
		}
		if index == len(widths)-1 {
			builder.WriteString(cell)
			break
		}
		builder.WriteString(PadRight(cell, width))
		builder.WriteString(spaces(columnGap))
	}
	_, _ = io.WriteString(writer, strings.TrimRight(builder.String(), " ")+"\n")
}

func writeKeyValue(writer io.Writer, items []Item) {
	width := 0
	for _, item := range items {
		if itemWidth := StringWidth(cleanCell(item.Key)) + 1; itemWidth > width {
			width = itemWidth
		}
	}
	for _, item := range items {
		label := cleanCell(item.Key) + ":"
		_, _ = io.WriteString(writer, PadRight(label, width)+spaces(columnGap)+cleanCell(item.Value)+"\n")
	}
}

// cleanText keeps the layout a paragraph or a document needs (`\n`, `\t`) and
// makes every other control character visible.
func cleanText(text string) string { return replaceControl(text, true) }

// cleanCell is one line: a tab, a newline or a carriage return would break the
// row or the column it is in.
func cleanCell(text string) string { return replaceControl(text, false) }

func replaceControl(text string, keepLayout bool) string {
	var builder strings.Builder
	builder.Grow(len(text))
	for _, character := range text {
		switch {
		case character == '\n' && keepLayout:
			builder.WriteRune(character)
		case character == '\n':
			builder.WriteByte(' ')
		case character == '\t' && keepLayout:
			builder.WriteRune(character)
		case isControl(character):
			builder.WriteString(visibleEscape(character))
		default:
			builder.WriteRune(character)
		}
	}
	return builder.String()
}

// isControl reports a character a terminal acts on instead of printing: C0,
// DEL, and the C1 range that arrived as UTF-8.
func isControl(character rune) bool {
	return character < 0x20 || character == 0x7f || (character >= 0x80 && character <= 0x9f)
}

// visibleEscape renders one control character so a reader can see it was there.
func visibleEscape(character rune) string {
	switch character {
	case '\n':
		return `\n`
	case '\r':
		return `\r`
	case '\t':
		return `\t`
	}
	if character <= 0x1f || character == 0x7f {
		return fmt.Sprintf(`\x%02x`, character)
	}
	return fmt.Sprintf(`\u%04x`, character)
}
