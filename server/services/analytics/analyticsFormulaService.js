const MAX_FORMULA_LENGTH = 500;
const TOKEN_PATTERN = /\s*(\d+(?:\.\d+)?|[A-Za-z_][\w.]*|[-+*/()])/y;
const PRECEDENCE = Object.freeze({ '+': 1, '-': 1, '*': 2, '/': 2 });

function rowFieldValue(row, field) {
  if (!row || !field) return 0;
  const value = row[field];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function tokenize(expression) {
  const tokens = [];
  TOKEN_PATTERN.lastIndex = 0;
  while (TOKEN_PATTERN.lastIndex < expression.length) {
    const start = TOKEN_PATTERN.lastIndex;
    const match = TOKEN_PATTERN.exec(expression);
    if (!match) {
      if (!expression.slice(start).trim()) break;
      return null;
    }
    tokens.push(match[1]);
  }
  return tokens;
}

/**
 * Compiles a formula to RPN using only numbers, known column keys, + - * / and parentheses.
 * Never evaluates code; unknown identifiers make the formula invalid.
 */
function compileFormula(expression, fieldNames) {
  const source = String(expression || '').trim();
  if (!source || source.length > MAX_FORMULA_LENGTH) return null;
  const tokens = tokenize(source);
  if (!tokens?.length) return null;

  const known = new Set(fieldNames);
  const output = [];
  const ops = [];
  let expectOperand = true;

  for (const token of tokens) {
    if (/^\d/.test(token) || /^[A-Za-z_]/.test(token)) {
      if (!expectOperand) return null;
      if (/^\d/.test(token)) output.push({ num: Number(token) });
      else if (known.has(token)) output.push({ field: token });
      else return null;
      expectOperand = false;
    } else if (token === '(') {
      if (!expectOperand) return null;
      ops.push(token);
    } else if (token === ')') {
      if (expectOperand) return null;
      while (ops.length && ops[ops.length - 1] !== '(') output.push({ op: ops.pop() });
      if (!ops.length) return null;
      ops.pop();
    } else if (expectOperand && token === '-') {
      output.push({ num: 0 });
      ops.push('u-');
    } else {
      if (expectOperand) return null;
      while (ops.length && ops[ops.length - 1] !== '(' && (ops[ops.length - 1] === 'u-' || PRECEDENCE[ops[ops.length - 1]] >= PRECEDENCE[token])) {
        output.push({ op: ops.pop() });
      }
      ops.push(token);
      expectOperand = true;
    }
  }
  if (expectOperand) return null;
  while (ops.length) {
    const op = ops.pop();
    if (op === '(') return null;
    output.push({ op });
  }
  return output;
}

/** Returns null for division by zero or non-finite results. */
function evaluateFormula(rpn, row) {
  const stack = [];
  for (const item of rpn) {
    if (item.num !== undefined) stack.push(item.num);
    else if (item.field) stack.push(rowFieldValue(row, item.field));
    else {
      const b = stack.pop();
      const a = stack.pop();
      if (item.op === '/' && b === 0) return null;
      stack.push(item.op === '+' ? a + b : item.op === '*' ? a * b : item.op === '/' ? a / b : a - b);
    }
  }
  const result = stack[0];
  return Number.isFinite(result) ? result : null;
}

function applyCalculatedFields(result, calculatedFields) {
  if (!calculatedFields?.length || !result?.rows) return result;

  const defs = calculatedFields
    .map((entry) => {
      const key = entry.key || entry.field || entry.label;
      const expression = entry.expression || entry.formula;
      if (!key || !expression) return null;
      return { key: String(key), label: entry.label || key, expression: String(expression) };
    })
    .filter(Boolean);

  if (!defs.length) return result;

  const columns = [...(result.columns || [])];
  const rows = (result.rows || []).map((row) => ({ ...row }));

  for (const def of defs) {
    const rpn = compileFormula(def.expression, Object.keys(rows[0] || {}));
    if (!rpn) continue;

    for (const row of rows) row[def.key] = evaluateFormula(rpn, row);

    if (!columns.some((col) => col.key === def.key)) {
      columns.push({
        key: def.key,
        label: def.label,
        type: 'number',
        moduleKey: result.meta?.moduleKey,
        calculated: true,
      });
    }
  }

  return { ...result, columns, rows };
}

module.exports = {
  applyCalculatedFields,
  compileFormula,
  evaluateFormula,
};
