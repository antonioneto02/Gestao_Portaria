'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const r = require('../../models/portariaPlacas');

const relogio = (t) => r.parseRelogio(t);
const mov = (id, sentido, dt, local = 'MATRIZ', extra = {}) => ({ ID: id, PLACA: 'ABC1D23', SENTIDO: sentido, LOCAL: local, DT_EVENTO: relogio(dt), CANCELADO: 0, ...extra });

test('placa: normaliza para maiúsculas, sem hífen e sem espaço', () => {
  assert.equal(r.normalizarPlaca(' abc-1d23 '), 'ABC1D23');
  assert.equal(r.normalizarPlaca(null), '');
});

test('placa: aceita formato antigo e Mercosul', () => {
  assert.deepEqual(r.validarPlaca('abc-1234'), { ok: true, placa: 'ABC1234', formato: 'ANTIGA' });
  assert.deepEqual(r.validarPlaca('ABC1D23'), { ok: true, placa: 'ABC1D23', formato: 'MERCOSUL' });
  assert.deepEqual(r.validarPlaca('rjy 2e17'), { ok: true, placa: 'RJY2E17', formato: 'MERCOSUL' });
});

test('placa: recusa vazia, curta, longa, só letras e formato misto errado', () => {
  for (const ruim of ['', '   ', 'ABC12', 'ABC12345', 'ABCDEFG', '1234567', 'AB1C234', 'ABCD123', 'ABC1DD3']) {
    const v = r.validarPlaca(ruim);
    assert.equal(v.ok, false, `deveria recusar "${ruim}"`);
    assert.ok(v.erro);
  }
});

test('sentido: placa fora do pátio sugere ENTROU', () => {
  const e = r.estadoDaPlaca([], 'MATRIZ');
  assert.equal(e.noPatio, false);
  assert.equal(e.sentidoSugerido, 'ENTROU');
  const depoisDeSair = r.estadoDaPlaca([mov(1, 'ENTROU', '2026-12-10 08:00'), mov(2, 'SAIU', '2026-12-10 09:00')], 'MATRIZ');
  assert.equal(depoisDeSair.sentidoSugerido, 'ENTROU');
});

test('sentido: placa no pátio sugere SAIU e informa desde quando', () => {
  const e = r.estadoDaPlaca([mov(2, 'ENTROU', '2026-12-10 08:00')], 'MATRIZ');
  assert.equal(e.noPatio, true);
  assert.equal(e.sentidoSugerido, 'SAIU');
  assert.equal(r.formatarRelogio(e.desde), '2026-12-10 08:00:00');
});

test('sentido: usa o último movimento por data, não pela ordem recebida', () => {
  const e = r.estadoDaPlaca([mov(3, 'SAIU', '2026-12-10 09:00'), mov(1, 'ENTROU', '2026-12-10 08:00'), mov(4, 'ENTROU', '2026-12-10 10:00')], 'MATRIZ');
  assert.equal(e.sentidoSugerido, 'SAIU');
});

test('sentido: movimento cancelado não conta', () => {
  const movs = [mov(1, 'ENTROU', '2026-12-10 08:00'), mov(2, 'SAIU', '2026-12-10 09:00', 'MATRIZ', { CANCELADO: 1 })];
  assert.equal(r.estadoDaPlaca(movs, 'MATRIZ').sentidoSugerido, 'SAIU');
  assert.equal(r.estadoDaPlaca([mov(1, 'ENTROU', '2026-12-10 08:00', 'MATRIZ', { CANCELADO: true })], 'MATRIZ').sentidoSugerido, 'ENTROU');
});

test('sentido: o estado é por local; entrada em outro local vira alerta', () => {
  const movs = [mov(1, 'ENTROU', '2026-12-10 08:00', 'MATRIZ')];
  const noGuatupe = r.estadoDaPlaca(movs, 'GUATUPE');
  assert.equal(noGuatupe.sentidoSugerido, 'ENTROU');
  assert.equal(noGuatupe.emOutroLocal.length, 1);
  assert.equal(noGuatupe.emOutroLocal[0].local, 'MATRIZ');
  assert.equal(r.estadoDaPlaca(movs, 'MATRIZ').emOutroLocal.length, 0);
});

const AGORA = '2026-12-10 15:00:00';

test('retroativo: exige observação', () => {
  const v = r.validarRetroativo({ dtEvento: '2026-12-10T14:00', agora: AGORA, obs: '  ' });
  assert.equal(v.ok, false);
  assert.match(v.erro, /observação/);
});

test('retroativo: nunca no futuro (nem por 1 segundo)', () => {
  assert.equal(r.validarRetroativo({ dtEvento: '2026-12-10T15:00:01', agora: AGORA, obs: 'esqueci' }).ok, false);
  assert.equal(r.validarRetroativo({ dtEvento: '2027-01-01T00:00', agora: AGORA, obs: 'x' }).ok, false);
});

test('retroativo: aceita passado e o próprio instante; recusa muito antigo e lixo', () => {
  assert.equal(r.validarRetroativo({ dtEvento: '2026-12-10T14:30', agora: AGORA, obs: 'rádio caiu' }).ok, true);
  assert.equal(r.validarRetroativo({ dtEvento: '2026-12-10 15:00:00', agora: AGORA, obs: 'x' }).ok, true);
  assert.equal(r.validarRetroativo({ dtEvento: '2026-11-01T10:00', agora: AGORA, obs: 'x' }).ok, false);
  assert.equal(r.validarRetroativo({ dtEvento: 'ontem', agora: AGORA, obs: 'x' }).ok, false);
  assert.equal(r.validarRetroativo({ dtEvento: '2026-02-30T10:00', agora: AGORA, obs: 'x' }).ok, false);
});

test('registro: mínimo é placa + sentido + local; tipo padrão CARGA; placa normalizada', () => {
  const v = r.validarRegistro({ placa: 'abc-1d23', sentido: 'entrou', local: 'matriz' }, { agora: relogio(AGORA) });
  assert.equal(v.ok, true);
  assert.deepEqual(v.dados, { placa: 'ABC1D23', sentido: 'ENTROU', local: 'MATRIZ', tipo: 'CARGA', nome: null, documento: null, obs: null, dtEvento: null });
});

test('registro: recusa placa, sentido, local ou tipo inválidos', () => {
  const base = { placa: 'ABC1D23', sentido: 'SAIU', local: 'GUATUPE' };
  assert.equal(r.validarRegistro({ ...base, placa: 'XX' }, {}).ok, false);
  assert.equal(r.validarRegistro({ ...base, sentido: 'PASSOU' }, {}).ok, false);
  assert.equal(r.validarRegistro({ ...base, local: 'CD' }, {}).ok, false);
  assert.equal(r.validarRegistro({ ...base, tipo: 'ALIEN' }, {}).ok, false);
  assert.equal(r.validarRegistro({ ...base, tipo: 'fornecedor', nome: ' Transp.  X ', documento: '123' }, {}).dados.nome, 'Transp. X');
});

test('registro: retroativo só com horário válido e observação; sem dt_evento fica automático', () => {
  const base = { placa: 'ABC1D23', sentido: 'ENTROU', local: 'MATRIZ' };
  const agora = relogio(AGORA);
  assert.equal(r.validarRegistro({ ...base, dt_evento: '2026-12-10T14:00' }, { agora }).ok, false);
  assert.equal(r.validarRegistro({ ...base, dt_evento: '2026-12-10T16:00', obs: 'x' }, { agora }).ok, false);
  const ok = r.validarRegistro({ ...base, dt_evento: '2026-12-10T14:00', obs: 'porteiro anterior não lançou' }, { agora });
  assert.equal(ok.ok, true);
  assert.equal(r.formatarRelogio(ok.dados.dtEvento), '2026-12-10 14:00:00');
  assert.equal(r.validarRegistro(base, { agora }).dados.dtEvento, null);
});

test('gravação: SQL Server grava o relógio; PostgreSQL formata em -03:00', () => {
  const dt = relogio('2026-12-10 14:00:00');
  assert.equal(r.dataParaGravacao(dt, 'mssql'), dt);
  assert.equal(r.dataParaGravacao(dt, 'postgres').toISOString(), '2026-12-10T17:00:00.000Z');
  assert.equal(r.dataParaGravacao(null, 'mssql'), undefined);
});

test('permanência: formata minutos, horas e dias', () => {
  assert.equal(r.formatarPermanencia(35 * 60000), '35min');
  assert.equal(r.formatarPermanencia(125 * 60000), '2h 05min');
  assert.equal(r.formatarPermanencia(50 * 3600000), '2d 2h');
  assert.equal(r.formatarPermanencia(-5000), '0min');
});
