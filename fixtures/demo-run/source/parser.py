# FIXTURE DATA — trimmed excerpt for SubMigrate Studio; not a real source checkout.
from jmespath import ast
from jmespath import lexer
from jmespath import exceptions


class Parser(object):
    BINDING_POWER = {
        'eof': 0, 'unquoted_identifier': 0, 'quoted_identifier': 0,
        'literal': 0, 'rbracket': 0, 'rparen': 0, 'comma': 0, 'rbrace': 0,
        'number': 0, 'current': 0, 'expref': 0, 'colon': 0,
        'pipe': 1, 'or': 2, 'and': 3, 'eq': 5, 'gt': 5, 'lt': 5, 'gte': 5,
        'lte': 5, 'ne': 5, 'flatten': 9, 'star': 20, 'filter': 21,
        'dot': 40, 'not': 45, 'lbrace': 50, 'lbracket': 55, 'lparen': 60,
    }
    _CACHE = {}
    _MAX_SIZE = 128

    def parse(self, expression):
        cached = self._CACHE.get(expression)
        if cached is not None:
            return cached
        parsed_result = self._do_parse(expression)
        self._CACHE[expression] = parsed_result
        if len(self._CACHE) > self._MAX_SIZE:
            self._free_cache_entries()
        return parsed_result

    def _expression(self, binding_power=0):
        left_token = self._lookahead_token(0)
        self._advance()
        nud_function = getattr(
            self, '_token_nud_%s' % left_token['type'],
            self._error_nud_token)
        left = nud_function(left_token)
        current_token = self._current_token()
        while binding_power < self.BINDING_POWER[current_token]:
            led = getattr(self, '_token_led_%s' % current_token, None)
            if led is None:
                error_token = self._lookahead_token(0)
                self._error_led_token(error_token)
            else:
                self._advance()
                left = led(left)
                current_token = self._current_token()
        return left
