'use strict';

/** Construye cláusulas WHERE parametrizadas de forma segura. */
function whereBuilder() {
  const clauses = [];
  const params = [];
  return {
    params,
    /** `sql` usa `?` como marcador para el valor. */
    add(sql, value) {
      params.push(value);
      clauses.push(sql.replaceAll('?', `$${params.length}`));
    },
    raw(sql) { clauses.push(sql); },
    param(value) { params.push(value); return `$${params.length}`; },
    get sql() { return clauses.length ? clauses.join(' AND ') : 'TRUE'; },
  };
}

/** Escapa comodines de LIKE en la búsqueda del usuario. */
const likeEscape = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

module.exports = { whereBuilder, likeEscape };
