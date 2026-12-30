package cli

// noEnvironment is the environment of a test that sets none: every variable is
// unset, which is not the same as set to an empty value.
func noEnvironment(string) (string, bool) { return "", false }
