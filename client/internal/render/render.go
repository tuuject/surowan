// Package render turns a server display document into text.
//
// The server decides both what to show and how: every cell, value and paragraph
// is already a formatted string, so this package only lays out the four block
// shapes and never interprets a business field. Markdown is written as it
// arrived; a table is aligned by terminal cell width, because a CJK glyph takes
// two cells and padding by rune count would shear the columns.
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
		_, _ = io.WriteString(writer, block.Title+"\n")
	}
	switch block.Format {
	case "text":
		if block.Text != "" {
			_, _ = io.WriteString(writer, block.Text+"\n")
		}
	case "table":
		writeTable(writer, block.Columns, block.Rows)
	case "key-value":
		writeKeyValue(writer, block.Items)
	case "markdown":
		if block.Markdown != "" {
			_, _ = io.WriteString(writer, block.Markdown)
			if !strings.HasSuffix(block.Markdown, "\n") {
				_, _ = io.WriteString(writer, "\n")
			}
		}
	default:
		// A format added later is shown as its JSON rather than dropped: the
		// client is older than the server's display vocabulary.
		encoded, err := json.Marshal(block)
		if err == nil {
			_, _ = writer.Write(encoded)
			_, _ = io.WriteString(writer, "\n")
		}
	}
}

// columnGap is the space between two columns. Two cells keeps the header
// readable without doubling the width of a narrow terminal.
const columnGap = 2

func writeTable(writer io.Writer, columns []string, rows [][]string) {
	widths := make([]int, len(columns))
	for index, column := range columns {
		widths[index] = StringWidth(cellText(column))
	}
	for _, row := range rows {
		for index := range columns {
			if index < len(row) {
				if width := StringWidth(cellText(row[index])); width > widths[index] {
					widths[index] = width
				}
			}
		}
	}
	writeRow(writer, columns, widths)
	dashes := make([]string, len(columns))
	for index, width := range widths {
		dashes[index] = strings.Repeat("-", width)
	}
	writeRow(writer, dashes, widths)
	for _, row := range rows {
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
			cell = cellText(cells[index])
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

// cellText keeps a cell on one line: a newline would break the row it is in.
func cellText(cell string) string { return strings.ReplaceAll(cell, "\n", " ") }

func writeKeyValue(writer io.Writer, items []Item) {
	width := 0
	for _, item := range items {
		if itemWidth := StringWidth(item.Key) + 1; itemWidth > width {
			width = itemWidth
		}
	}
	for _, item := range items {
		label := item.Key + ":"
		_, _ = io.WriteString(writer, PadRight(label, width)+spaces(columnGap)+item.Value+"\n")
	}
}
