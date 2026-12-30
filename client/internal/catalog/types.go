// Package catalog holds the shapes of the interface catalog a thin client reads
// before it calls anything. Every field mirrors the server's answer; the client
// interprets none of a business route's own fields, because it never sees one.
package catalog

import (
	"encoding/json"
	"strings"
)

// CommandSummary is one row of a group listing, a search or a browse answer.
type CommandSummary struct {
	Command          string  `json:"command"`
	Method           string  `json:"method"`
	Path             string  `json:"path"`
	Summary          string  `json:"summary"`
	Access           string  `json:"access"`
	Allowed          bool    `json:"allowed"`
	ProgrammaticOnly bool    `json:"programmatic_only"`
	Confirm          *string `json:"confirm"`
	Revision         *string `json:"revision"`
	HasDisplay       bool    `json:"has_display"`
}

// Positional is one path parameter of a command.
type Positional struct {
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`
	Values   []string `json:"values"`
	Optional bool     `json:"optional"`
}

// QueryParam is one query parameter of a command.
type QueryParam struct {
	Key         string `json:"key"`
	Description string `json:"description"`
}

// Body describes what a request body must carry.
type Body struct {
	// Kind is `none`, `optional` or `required`.
	Kind string `json:"kind"`
	// FileField is the key a whole-document body is stored under, for the prompt
	// editors.
	FileField *string `json:"file_field"`
	// Fixed is the body the route's dedicated command always sends.
	Fixed json.RawMessage `json:"fixed"`
}

// HasFixed reports a command that sends its own body.
func (b Body) HasFixed() bool {
	text := strings.TrimSpace(string(b.Fixed))
	return text != "" && text != "null"
}

// FixedBytes is the fixed body, or nil.
func (b Body) FixedBytes() []byte {
	if !b.HasFixed() {
		return nil
	}
	return b.Fixed
}

// FileFieldKey is the whole-document field, or the empty string.
func (b Body) FileFieldKey() string {
	if b.FileField == nil {
		return ""
	}
	return *b.FileField
}

// NullClearedBy names a body field whose `null` clears data another command
// removes behind a confirmation.
type NullClearedBy struct {
	Field   string `json:"field"`
	Command string `json:"command"`
	Method  string `json:"method"`
	Path    string `json:"path"`
}

// QueryPair is one query parameter of a revision read.
type QueryPair struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// RevisionRead is one request to make before a write whose revision the client
// can produce itself.
type RevisionRead struct {
	Method string      `json:"method"`
	Path   string      `json:"path"`
	Query  []QueryPair `json:"query"`
	Fields []string    `json:"fields"`
}

// RevisionDetail says where the `If-Match` value of a write comes from.
type RevisionDetail struct {
	Kind string `json:"kind"`
	// Automatic is true when `Reads` is a static request the client can perform.
	Automatic  bool           `json:"automatic"`
	Header     string         `json:"header"`
	ValueField *string        `json:"value_field"`
	Reads      []RevisionRead `json:"reads"`
	Hint       string         `json:"hint"`
}

// DocEntry is one pointer into the packed manual.
type DocEntry struct {
	Kind    string  `json:"kind"`
	Locale  string  `json:"locale"`
	ID      string  `json:"id"`
	Section *string `json:"section"`
}

// Documentation is the manual pointers of one command.
type Documentation struct {
	Group string     `json:"group"`
	Pages []DocEntry `json:"pages"`
}

// Detail is the catalog's answer for one method and path. A route two commands
// share answers both.
type Detail struct {
	CommandSummary
	Positional    []Positional    `json:"positional"`
	Query         []QueryParam    `json:"query"`
	Body          Body            `json:"body"`
	NullClearedBy []NullClearedBy `json:"null_cleared_by"`
	Response      string          `json:"response"`
	Revision      *RevisionDetail `json:"revision_detail"`
	Documentation *Documentation  `json:"documentation"`
	Origin        bool            `json:"origin"`
}

// Group is one catalog group.
type Group struct {
	ID          string `json:"id"`
	Page        string `json:"page"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Count       int    `json:"count"`
}

// Browse is the top-level answer: one row per group.
type Browse struct {
	ProtocolVersion int     `json:"protocol_version"`
	Groups          []Group `json:"groups"`
}

// GroupView lists one group's commands.
type GroupView struct {
	ProtocolVersion int              `json:"protocol_version"`
	Group           Group            `json:"group"`
	Commands        []CommandSummary `json:"commands"`
	Total           int              `json:"total"`
}

// SearchView is a ranked, paged search over the catalog.
type SearchView struct {
	ProtocolVersion int              `json:"protocol_version"`
	Query           string           `json:"query"`
	Offset          int              `json:"offset"`
	Limit           int              `json:"limit"`
	Total           int              `json:"total"`
	NextOffset      *int             `json:"next_offset"`
	Commands        []CommandSummary `json:"commands"`
}

// CommandView is the detail answer for one method and path.
type CommandView struct {
	ProtocolVersion int      `json:"protocol_version"`
	Method          string   `json:"method"`
	Path            string   `json:"path"`
	Commands        []Detail `json:"commands"`
}
