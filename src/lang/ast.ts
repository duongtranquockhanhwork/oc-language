import type { Span } from './source.ts';

export type BinaryOperator = '+' | '-' | '*' | '/' | '%' | '==' | '!=' | '<' | '<=' | '>' | '>=';
export type ArithmeticOperator = '+' | '-' | '*' | '/' | '%';

export type Expr =
  | { kind: 'literal'; value: number | string | boolean | null; span: Span }
  | { kind: 'template'; parts: Expr[]; span: Span }
  | { kind: 'name'; name: string; span: Span }
  | { kind: 'array'; items: Expr[]; span: Span }
  | { kind: 'map'; entries: { key: Expr; value: Expr }[]; span: Span }
  | { kind: 'fn'; fn: FunctionNode; span: Span }
  | { kind: 'unary'; op: '-' | 'not'; operand: Expr; span: Span }
  | { kind: 'binary'; op: BinaryOperator; left: Expr; right: Expr; span: Span }
  | { kind: 'logical'; op: 'and' | 'or'; left: Expr; right: Expr; span: Span }
  /** `if a { b } else { c }` where a value is expected. */
  | { kind: 'choice'; condition: Expr; then: Expr; otherwise: Expr; span: Span }
  | { kind: 'call'; callee: Expr; args: Expr[]; span: Span }
  | IndexExpr;

/** Both `target[index]` and `target.name`; the latter has a string literal as its index. */
export interface IndexExpr {
  kind: 'index';
  target: Expr;
  index: Expr;
  span: Span;
}

export interface Binding {
  name: string;
  span: Span;
}

export interface FunctionNode {
  /** Null for a function without a name. */
  name: string | null;
  params: Binding[];
  body: Block;
  span: Span;
}

export interface Block {
  body: Stmt[];
  span: Span;
}

export type Stmt =
  | { kind: 'let'; binding: Binding; value: Expr; span: Span }
  | { kind: 'fnDecl'; binding: Binding; fn: FunctionNode; span: Span }
  | {
      kind: 'assign';
      target: { kind: 'name'; name: string; span: Span } | IndexExpr;
      op: ArithmeticOperator | null;
      value: Expr;
      span: Span;
    }
  | { kind: 'expr'; expr: Expr; span: Span }
  | { kind: 'block'; block: Block; span: Span }
  | { kind: 'if'; condition: Expr; then: Block; otherwise: Stmt | null; span: Span }
  | { kind: 'while'; condition: Expr; body: Block; span: Span }
  | { kind: 'for'; bindings: Binding[]; iterable: Iterable; body: Block; header: Span; span: Span }
  | { kind: 'try'; body: Block; binding: Binding | null; handler: Block; span: Span }
  | { kind: 'break' | 'continue'; span: Span }
  | { kind: 'return'; value: Expr | null; span: Span };

export type Iterable =
  { kind: 'value'; expr: Expr; span: Span } | { kind: 'range'; from: Expr; to: Expr; span: Span };

export type Program = Stmt[];
