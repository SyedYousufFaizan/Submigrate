// FIXTURE DATA — hand-written sample for SubMigrate Studio; not produced by a real run.
package jmespath

import "fmt"

// NodeType tags an ASTNode (Python used plain dicts: {"type": ..., "children": ...}).
type NodeType int

const (
	NodeField NodeType = iota
	NodeSubexpression
	NodeIndex
	NodeSlice
	NodeProjection
	NodeFilterProjection
	NodeFunction
	NodeLiteral
	NodeCurrent
)

type ASTNode struct {
	Type     NodeType
	Value    any
	Children []ASTNode
}

type TokenType int

type Token struct {
	Type  TokenType
	Value string
	Start int
	End   int // exclusive, like lexer.py
}

// Error carries one of the contract categories: lexer, parse, type, arity, unknown_function.
type Error struct {
	Category   string
	Msg        string
	Expression string
	Offset     int
}

func (e *Error) Error() string {
	return fmt.Sprintf("%s error: %s\n%s\n%*s", e.Category, e.Msg, e.Expression, e.Offset+1, "^")
}
