// Package clierr is the one failure type the CLI speaks: a stable
// machine-readable code, a message, and the process exit code that goes with
// it. Every command turns its failures into this shape so the caller sees the
// same document whatever went wrong.
package clierr

import (
	"errors"
	"fmt"
)

// The exit codes the old CLI established, kept so scripts do not have to change.
const (
	// ExitOK means the command did what it was asked to.
	ExitOK = 0
	// ExitFailed means a request was made and did not succeed, or the client
	// could not carry on with the request it needed.
	ExitFailed = 1
	// ExitUsage means the arguments, the input or the credential are not
	// usable, so no request was worth making.
	ExitUsage = 2
)

// Error is a failure with a code and an exit status.
type Error struct {
	Code    string
	Message string
	Exit    int
	// FromServer marks a code the server chose. A client's own code is part of
	// the interface a script matches on, so it is never rewritten by redaction;
	// a server's can echo a credential and is.
	FromServer bool
}

func (e *Error) Error() string { return e.Message }

// Usage is a bad invocation: an unknown flag, an unparsable value, a
// credential that is missing or unreadable. Nothing was sent.
func Usage(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...), Exit: ExitUsage}
}

// Failed is a request that did not succeed, or a server this client cannot
// talk to.
func Failed(code, format string, args ...any) *Error {
	return &Error{Code: code, Message: fmt.Sprintf(format, args...), Exit: ExitFailed}
}

// Of reports the error as a *Error, falling back to an internal failure for
// anything else: a bug must still exit non-zero with a JSON document rather
// than a stack trace on stderr.
func Of(err error) *Error {
	var coded *Error
	if errors.As(err, &coded) {
		return coded
	}
	return &Error{Code: "internal_error", Message: err.Error(), Exit: ExitFailed}
}

// ExitOf is the process exit code for an error.
func ExitOf(err error) int {
	return Of(err).Exit
}
