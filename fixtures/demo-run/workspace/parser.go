// FIXTURE DATA — hand-written sample for SubMigrate Studio; not produced by a real run.
package jmespath

// bindingPower is copied from parser.py BINDING_POWER (order matters: see commit c42d9e0).
var bindingPower = map[TokenType]int{
	tokEOF: 0, tokUnquotedIdentifier: 0, tokRbracket: 0, tokRparen: 0, tokComma: 0, tokRbrace: 0,
	tokNumber: 0, tokCurrent: 0, tokColon: 0, tokDot: 40, tokStar: 20, tokLbrace: 50, tokLparen: 60,
}

type parser struct {
	tokens []Token
	index  int
	expr   string
}

// Parse mirrors Parser.parse in parser.py (trimmed for the fixture).
func Parse(expression string) (ASTNode, error) {
	toks, err := Tokenize(expression)
	if err != nil {
		return ASTNode{}, err
	}
	p := &parser{tokens: toks, expr: expression}
	node, err := p.expression(0)
	if err != nil {
		return ASTNode{}, err
	}
	if t := p.current(); t.Type != tokEOF {
		return ASTNode{}, &Error{Category: "parse", Msg: "Unexpected token: " + t.Value, Expression: expression, Offset: t.Start}
	}
	return node, nil
}

func (p *parser) current() Token { return p.tokens[p.index] }

func (p *parser) expression(rbp int) (ASTNode, error) {
	left := ASTNode{Type: NodeField, Value: p.current().Value}
	p.index++
	for rbp < bindingPower[p.current().Type] {
		t := p.current()
		p.index++
		right, err := p.expression(bindingPower[t.Type])
		if err != nil {
			return ASTNode{}, err
		}
		left = ASTNode{Type: NodeSubexpression, Children: []ASTNode{left, right}}
	}
	return left, nil
}
