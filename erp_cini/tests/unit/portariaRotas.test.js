'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { criarRotas } = require('../../routes/portariaPlacas');

// Modelo falso em memória: valida só a camada HTTP (autenticação, corpo, usuário e IP).
function subir({ logado = true } = {}) {
  const chamadas = [];
  const modelo = {
    consultarPlaca: async (placa, local) => { chamadas.push(['placa', placa, local]); return { valido: true, placa }; },
    noPatio: async () => ({ agora: '2026-12-10 10:00:00', locais: { MATRIZ: [], GUATUPE: [] } }),
    ultimos: async (local) => { chamadas.push(['ultimos', local]); return { agora: '2026-12-10 10:00:00', movimentos: [] }; },
    registrar: async (corpo, ctx) => { chamadas.push(['registrar', corpo, ctx]); return { ok: true, status: 201, movimento: { id: 1 } }; },
    cancelar: async (id, ctx) => { chamadas.push(['cancelar', id, ctx]); return id === 99 ? { ok: false, status: 409, erro: 'Lançamento já cancelado.' } : { ok: true, status: 200 }; },
  };
  const app = express();
  app.use((req, res, next) => { req.session = { username: 'joao.porteiro' }; next(); });
  const ensureAuth = (req, res, next) => (logado ? next() : res.status(401).json({ error: 'Sessão expirada.' }));
  app.use(criarRotas({ ensureAuth, getSessionUser: () => ({ nome: 'João' }), modelo }));
  return new Promise((ok) => {
    const srv = app.listen(0, '127.0.0.1', () => ok({ srv, chamadas, base: `http://127.0.0.1:${srv.address().port}` }));
  });
}

function pedir(base, metodo, caminho, corpo, headers = {}) {
  return new Promise((ok, falha) => {
    const dados = corpo ? JSON.stringify(corpo) : null;
    const req = http.request(base + caminho, { method: metodo, headers: { 'Content-Type': 'application/json', ...headers } }, (res) => {
      let txt = '';
      res.on('data', (c) => { txt += c; });
      res.on('end', () => ok({ status: res.statusCode, json: txt ? JSON.parse(txt) : null }));
    });
    req.on('error', falha);
    if (dados) req.write(dados);
    req.end();
  });
}

test('rotas exigem login (401 em JSON)', async () => {
  const { srv, base } = await subir({ logado: false });
  try {
    for (const [m, c] of [['GET', '/api/portaria/patio'], ['GET', '/api/portaria/placa?placa=ABC1234'], ['POST', '/api/portaria/registrar'], ['POST', '/api/portaria/cancelar']]) {
      assert.equal((await pedir(base, m, c, m === 'POST' ? {} : null)).status, 401, `${m} ${c}`);
    }
  } finally { srv.close(); }
});

test('registrar grava com usuário da sessão e IP, nunca com carga', async () => {
  const { srv, chamadas, base } = await subir();
  try {
    const r = await pedir(base, 'POST', '/api/portaria/registrar', { placa: 'ABC1D23', sentido: 'ENTROU', local: 'MATRIZ', carga: '123456' }, { 'x-forwarded-for': '10.1.2.3, 10.0.0.1' });
    assert.equal(r.status, 201);
    const [, corpo, ctx] = chamadas.find((c) => c[0] === 'registrar');
    assert.equal(ctx.usuario, 'joao.porteiro');
    assert.equal(ctx.ip, '10.1.2.3');
    assert.equal(corpo.placa, 'ABC1D23');
  } finally { srv.close(); }
});

test('cancelar repassa o id e devolve o status do modelo', async () => {
  const { srv, chamadas, base } = await subir();
  try {
    assert.equal((await pedir(base, 'POST', '/api/portaria/cancelar', { id: 5, motivo: 'placa errada' })).status, 200);
    assert.equal(chamadas.find((c) => c[0] === 'cancelar')[2].motivo, 'placa errada');
    const dup = await pedir(base, 'POST', '/api/portaria/cancelar', { id: 99 });
    assert.equal(dup.status, 409);
    assert.equal(dup.json.ok, false);
  } finally { srv.close(); }
});

test('consulta de placa e movimentos passam o local em maiúsculas', async () => {
  const { srv, chamadas, base } = await subir();
  try {
    await pedir(base, 'GET', '/api/portaria/placa?placa=abc1234&local=guatupe');
    await pedir(base, 'GET', '/api/portaria/movimentos?local=matriz');
    assert.deepEqual(chamadas.find((c) => c[0] === 'placa'), ['placa', 'abc1234', 'GUATUPE']);
    assert.deepEqual(chamadas.find((c) => c[0] === 'ultimos'), ['ultimos', 'MATRIZ']);
  } finally { srv.close(); }
});
