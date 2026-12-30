package render

import (
	"strings"
	"testing"
)

/**
 * A CJK glyph occupies two cells, so a table padded by rune count would shear.
 * These expected strings are written by hand in cells, not computed with
 * PadRight, so a width regression cannot hide behind the helper it broke.
 */
func TestTableAlignsFullWidthColumns(t *testing.T) {
	document := Document{Blocks: []Block{{
		Format:  "table",
		Columns: []string{"id", "名前"},
		Rows:    [][]string{{"1", "日本語"}, {"22", "ab"}},
	}}}
	want := strings.Join([]string{
		"id  名前",
		"--  ------",
		"1   日本語",
		"22  ab",
		"",
	}, "\n")
	if got := RenderDocument(document); got != want {
		t.Fatalf("table:\n%q\nwant:\n%q", got, want)
	}
}

/** The last column is not padded, so a row carries no invisible trailing spaces. */
func TestTableDoesNotPadTheLastColumn(t *testing.T) {
	document := Document{Blocks: []Block{{
		Format:  "table",
		Columns: []string{"a", "b"},
		Rows:    [][]string{{"1", "2"}},
	}}}
	if got := RenderDocument(document); got != "a  b\n-  -\n1  2\n" {
		t.Fatalf("table = %q", got)
	}
}

/** A row shorter than the header still aligns, and a newline inside a cell does not break the row. */
func TestTableToleratesAnIncompleteRow(t *testing.T) {
	document := Document{Blocks: []Block{{
		Format:  "table",
		Columns: []string{"a", "b"},
		Rows:    [][]string{{"1"}, {"x\ny", "2"}},
	}}}
	want := "a    b\n---  -\n1\nx y  2\n"
	if got := RenderDocument(document); got != want {
		t.Fatalf("table = %q, want %q", got, want)
	}
}

func TestKeyValueAlignsByCellWidth(t *testing.T) {
	document := Document{Blocks: []Block{{
		Format: "key-value",
		Items:  []Item{{Key: "名前", Value: "x"}, {Key: "id", Value: "1"}},
	}}}
	want := "名前:  x\nid:    1\n"
	if got := RenderDocument(document); got != want {
		t.Fatalf("key-value = %q, want %q", got, want)
	}
}

/** Markdown is the server's document and is written exactly as it arrived. */
func TestMarkdownIsWrittenVerbatim(t *testing.T) {
	markdown := "# Title\n\n| a | b |\n| - | - |\n| 1 | 2 |\n"
	document := Document{Blocks: []Block{{Format: "markdown", Markdown: markdown}}}
	if got := RenderDocument(document); got != markdown {
		t.Fatalf("markdown = %q, want %q", got, markdown)
	}
	// Without a trailing newline one is added, so the next block starts on a line
	// of its own.
	document = Document{Blocks: []Block{{Format: "markdown", Markdown: "text"}}}
	if got := RenderDocument(document); got != "text\n" {
		t.Fatalf("markdown = %q", got)
	}
}

func TestTextAndTitles(t *testing.T) {
	document := Document{Blocks: []Block{
		{Format: "text", Title: "Page", Text: "Showing 1–10 of 42"},
		{Format: "text", Text: "second"},
	}}
	want := "Page\nShowing 1–10 of 42\n\nsecond\n"
	if got := RenderDocument(document); got != want {
		t.Fatalf("document = %q, want %q", got, want)
	}
}

// A format this client does not know is shown as the server sent it, rather
// than dropped or reduced to the fields this client happens to model.
func TestAnUnknownFormatFallsBackToTheServersJSON(t *testing.T) {
	document, err := ParseDocument([]byte(`{"blocks":[{"format":"chart","series":["a","b"],"extra":{"deep":1}}]}`))
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	got := RenderDocument(document)
	if !strings.Contains(got, `"series":["a","b"]`) || !strings.Contains(got, `"extra":{"deep":1}`) {
		t.Fatalf("an unknown block lost the server's fields: %q", got)
	}
}

func TestParseDocumentRejectsANonDocument(t *testing.T) {
	if _, err := ParseDocument([]byte(`{"error":"not_found"}`)); err == nil {
		t.Fatal("an error answer parsed as a display document")
	}
	// An empty document is still a display document: the route answered blocks
	// and there were none.
	if document, err := ParseDocument([]byte(`{"blocks":[]}`)); err != nil || document.Blocks == nil {
		t.Fatalf("an empty display document = %+v, %v", document, err)
	}
}

/**
 * Chat titles and memo summaries are written by chat members, so a terminal
 * escape sequence in one of them would be handed to the administrator's
 * terminal. Every control character is made visible instead.
 */
func TestControlCharactersAreMadeVisible(t *testing.T) {
	document := Document{Blocks: []Block{
		{Format: "text", Title: "Ti\x1btle", Text: "a\x1b[31mred\x07b\rc"},
		{Format: "table", Columns: []string{"na\tme", "v"}, Rows: [][]string{{"a\x1bb", "c\rd"}}},
		{Format: "key-value", Items: []Item{{Key: "k\x1b", Value: "v\u0085"}}},
		{Format: "markdown", Markdown: "# t\x1b[0m\n\nbody\r\n"},
	}}
	got := RenderDocument(document)
	for _, character := range []rune{0x1b, 0x07, 0x0d, 0x85} {
		if strings.ContainsRune(got, character) {
			t.Fatalf("a control character %U survived: %q", character, got)
		}
	}
	for _, want := range []string{`Ti\x1btle`, `a\x1b[31mred\x07b\rc`, `\u0085`, `na\tme`, `# t\x1b[0m`} {
		if !strings.Contains(got, want) {
			t.Fatalf("output %q does not contain %q", got, want)
		}
	}
}

/** A table's columns are measured after the replacement, so they still line up. */
func TestTableWidthIsMeasuredAfterSanitizing(t *testing.T) {
	document := Document{Blocks: []Block{{
		Format:  "table",
		Columns: []string{"id", "v"},
		Rows:    [][]string{{"1", "a\x1bb"}},
	}}}
	want := strings.Join([]string{
		"id  v",
		"--  ------",
		"1   a\\x1bb",
		"",
	}, "\n")
	if got := RenderDocument(document); got != want {
		t.Fatalf("table = %q, want %q", got, want)
	}
}

/** Layout characters a paragraph needs survive; a carriage return never does. */
func TestProseKeepsNewlinesAndTabs(t *testing.T) {
	document := Document{Blocks: []Block{{Format: "text", Text: "one\ttwo\nthree\rfour"}}}
	want := "one\ttwo\nthree\\rfour\n"
	if got := RenderDocument(document); got != want {
		t.Fatalf("text = %q, want %q", got, want)
	}
}

func TestStringWidth(t *testing.T) {
	for text, want := range map[string]int{"": 0, "abc": 3, "名前": 4, "日本語": 6, "a名前b": 6} {
		if got := StringWidth(text); got != want {
			t.Fatalf("StringWidth(%q) = %d, want %d", text, got, want)
		}
	}
}
