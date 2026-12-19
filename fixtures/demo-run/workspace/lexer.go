// FIXTURE DATA — hand-written sample for SubMigrate Studio; not produced by a real run.
package jmespath

import "unicode"

var simpleTokens = map[rune]TokenType{
	'.': tokDot, '*': tokStar, ']': tokRbracket, ',': tokComma, ':': tokColon,
	'@': tokCurrent, '(': tokLparen, ')': tokRparen, '{': tokLbrace, '}': tokRbrace,
}

const (
	tokEOF TokenType = iota
	tokUnquotedIdentifier
	tokNumber
	tokDot
	tokStar
	tokRbracket
	tokComma
	tokColon
	tokCurrent
	tokLparen
	tokRparen
	tokLbrace
	tokRbrace
)

// Tokenize mirrors Lexer.tokenize in lexer.py (trimmed for the fixture).
func Tokenize(expression string) ([]Token, error) {
	src := []rune(expression)
	var out []Token
	for pos := 0; pos < len(src); {
		ch := src[pos]
		switch {
		case ch == ' ' || ch == '\t' || ch == '\n':
			pos++
		case simpleTokens[ch] != 0:
			out = append(out, Token{Type: simpleTokens[ch], Value: string(ch), Start: pos, End: pos + 1})
			pos++
		case unicode.IsLetter(ch) || ch == '_':
			start := pos
			for pos < len(src) && (unicode.IsLetter(src[pos]) || unicode.IsDigit(src[pos]) || src[pos] == '_') {
				pos++
			}
			out = append(out, Token{Type: tokUnquotedIdentifier, Value: string(src[start:pos]), Start: start, End: pos})
		default:
			return nil, &Error{Category: "lexer", Msg: "Unknown character: " + string(ch), Expression: expression, Offset: pos}
		}
	}
	out = append(out, Token{Type: tokEOF, Start: len(src), End: len(src)})
	return out, nil
}
