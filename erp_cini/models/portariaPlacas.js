'use strict';

// Regras puras da portaria por placa (sem banco): placa, sentido sugerido, retroativo e permanência.
// Horários são sempre "relógio de parede" do servidor de banco, guardados como Date com campos UTC
// iguais ao relógio (é assim que o driver devolve datetime sem fuso).

const LOCAIS = ['MATRIZ', 'GUATUPE'];
const TIPOS = ['CARGA', 'FORNECEDOR', 'VISITANTE', 'OUTRO'];
const SENTIDOS = ['ENTROU', 'SAIU'];
const MAX_RETROATIVO_DIAS = 7;
const JANELA_DUPLICIDADE_SEG = 20;

const RE_ANTIGA = /^[A-Z]{3}[0-9]{4}$/;
const RE_MERCOSUL = /^[A-Z]{3}[0-9][A-Z][0-9]{2}$/;

function normalizarPlaca(valor) {
  return String(valor === null || valor === undefined ? '' : valor).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function validarPlaca(valor) {
  const placa = normalizarPlaca(valor);
  if (!placa) return { ok: false, placa, erro: 'Informe a placa.' };
  if (RE_ANTIGA.test(placa)) return { ok: true, placa, formato: 'ANTIGA' };
  if (RE_MERCOSUL.test(placa)) return { ok: true, placa, formato: 'MERCOSUL' };
  return { ok: false, placa, erro: 'Placa inválida. Use o formato ABC1234 ou ABC1D23.' };
}

function ms(d) {
  if (d instanceof Date) return d.getTime();
  const t = parseRelogio(d);
  return t ? t.getTime() : NaN;
}

// "2026-12-10 14:32:05" ou "2026-12-10T14:32" -> Date com campos UTC = relógio. Inválido -> null.
function parseRelogio(texto) {
  if (texto instanceof Date) return Number.isNaN(texto.getTime()) ? null : texto;
  const m = String(texto || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const [a, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] || '0'].map(Number);
  const dt = new Date(Date.UTC(a, mo - 1, d, h, mi, s));
  const confere = dt.getUTCFullYear() === a && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d && dt.getUTCHours() === h && dt.getUTCMinutes() === mi;
  return confere && h < 24 && mi < 60 && s < 60 ? dt : null;
}

const dois = (n) => String(n).padStart(2, '0');

function formatarRelogio(d) {
  const dt = parseRelogio(d);
  if (!dt) return null;
  return `${dt.getUTCFullYear()}-${dois(dt.getUTCMonth() + 1)}-${dois(dt.getUTCDate())} ${dois(dt.getUTCHours())}:${dois(dt.getUTCMinutes())}:${dois(dt.getUTCSeconds())}`;
}

function ordenar(movs) {
  return [...movs].sort((a, b) => (ms(a.DT_EVENTO) - ms(b.DT_EVENTO)) || ((a.ID || 0) - (b.ID || 0)));
}

function cancelado(m) {
  return m.CANCELADO === true || Number(m.CANCELADO) === 1;
}

// movs: movimentos da placa (qualquer ordem; cancelados são ignorados).
// Estado por LOCAL: no pátio = último movimento válido naquele local é ENTROU.
function estadoDaPlaca(movs, local) {
  const validos = ordenar((movs || []).filter((m) => !cancelado(m)));
  const ultimoPorLocal = {};
  for (const m of validos) ultimoPorLocal[m.LOCAL] = m;
  const aqui = ultimoPorLocal[local] || null;
  const noPatio = !!aqui && aqui.SENTIDO === 'ENTROU';
  const emOutroLocal = LOCAIS.filter((l) => l !== local && ultimoPorLocal[l] && ultimoPorLocal[l].SENTIDO === 'ENTROU')
    .map((l) => ({ local: l, desde: ultimoPorLocal[l].DT_EVENTO, id: ultimoPorLocal[l].ID }));
  return {
    noPatio,
    sentidoSugerido: noPatio ? 'SAIU' : 'ENTROU',
    desde: noPatio ? aqui.DT_EVENTO : null,
    idEntrada: noPatio ? aqui.ID : null,
    ultimo: aqui ? { sentido: aqui.SENTIDO, dt_evento: aqui.DT_EVENTO } : null,
    emOutroLocal,
  };
}

// Valida o horário de um lançamento retroativo. agora = hora do banco (Date relógio).
function validarRetroativo({ dtEvento, agora, obs }) {
  const dt = parseRelogio(dtEvento);
  const ref = parseRelogio(agora);
  if (!dt) return { ok: false, erro: 'Horário retroativo inválido.' };
  if (!ref) return { ok: false, erro: 'Não foi possível conferir a hora do servidor.' };
  if (dt.getTime() > ref.getTime()) return { ok: false, erro: 'O horário não pode ser no futuro.' };
  if (ref.getTime() - dt.getTime() > MAX_RETROATIVO_DIAS * 86400000) return { ok: false, erro: `Retroativo máximo de ${MAX_RETROATIVO_DIAS} dias.` };
  if (!String(obs || '').trim()) return { ok: false, erro: 'Lançamento retroativo exige observação.' };
  return { ok: true, dt };
}

function formatarPermanencia(duracaoMs) {
  const min = Math.max(0, Math.floor(duracaoMs / 60000));
  const d = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${dois(m)}min`;
  return `${m}min`;
}

function limitar(valor, max) {
  const t = String(valor === null || valor === undefined ? '' : valor).replace(/\s+/g, ' ').trim();
  return t.slice(0, max);
}

// Valida o corpo de um registro. Devolve { ok, erro } ou { ok, dados } já normalizado.
function validarRegistro(corpo, { agora } = {}) {
  const c = corpo || {};
  const p = validarPlaca(c.placa);
  if (!p.ok) return { ok: false, erro: p.erro };
  const sentido = String(c.sentido || '').toUpperCase();
  if (!SENTIDOS.includes(sentido)) return { ok: false, erro: 'Informe ENTROU ou SAIU.' };
  const local = String(c.local || '').toUpperCase();
  if (!LOCAIS.includes(local)) return { ok: false, erro: 'Informe a portaria (Matriz ou Guatupê).' };
  const tipo = String(c.tipo || 'CARGA').toUpperCase();
  if (!TIPOS.includes(tipo)) return { ok: false, erro: 'Tipo inválido.' };
  const dados = {
    placa: p.placa,
    sentido,
    local,
    tipo,
    nome: limitar(c.nome, 200) || null,
    documento: limitar(c.documento, 30) || null,
    obs: limitar(c.obs, 500) || null,
    dtEvento: null,
  };
  if (c.dt_evento) {
    const r = validarRetroativo({ dtEvento: c.dt_evento, agora, obs: dados.obs });
    if (!r.ok) return { ok: false, erro: r.erro };
    dados.dtEvento = r.dt;
  }
  return { ok: true, dados };
}

// Valor a gravar: SQL Server grava o relógio como veio (driver em UTC); PostgreSQL formata no fuso -03:00.
function dataParaGravacao(dt, dialeto) {
  if (!dt) return undefined;
  if (dialeto === 'postgres') return new Date(`${formatarRelogio(dt).replace(' ', 'T')}-03:00`);
  return dt;
}

module.exports = {
  LOCAIS,
  TIPOS,
  SENTIDOS,
  MAX_RETROATIVO_DIAS,
  JANELA_DUPLICIDADE_SEG,
  normalizarPlaca,
  validarPlaca,
  parseRelogio,
  formatarRelogio,
  estadoDaPlaca,
  validarRetroativo,
  formatarPermanencia,
  validarRegistro,
  dataParaGravacao,
};
