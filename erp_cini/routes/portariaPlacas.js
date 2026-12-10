'use strict';

const express = require('express');

function ipDoRequest(req) {
  const bruto = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
  return bruto.replace(/^::ffff:/, '').slice(0, 45);
}

// Rotas da portaria por placa. Qualquer usuário logado registra (mesmo padrão das demais telas: só ensureAuth).
function criarRotas({ ensureAuth, getSessionUser, modelo }) {
  const router = express.Router();
  const usuario = (req) => (req.session && (req.session.username || req.session.user_name)) || getSessionUser(req).nome;
  const falha = (res, e, contexto) => {
    console.error(`portariaPlacas ${contexto}:`, e && e.message ? e.message : e);
    return res.status(500).json({ ok: false, erro: 'Erro interno. Tente novamente.' });
  };

  router.get('/portaria-placas', ensureAuth, (req, res) => {
    res.render('portaria_placas', { user: getSessionUser(req) });
  });

  router.get('/api/portaria/placa', ensureAuth, async (req, res) => {
    try {
      const local = String(req.query.local || '').toUpperCase();
      res.json(await modelo.consultarPlaca(req.query.placa, local));
    } catch (e) { falha(res, e, 'placa'); }
  });

  router.get('/api/portaria/patio', ensureAuth, async (req, res) => {
    try { res.json({ ok: true, ...(await modelo.noPatio()) }); } catch (e) { falha(res, e, 'patio'); }
  });

  router.get('/api/portaria/movimentos', ensureAuth, async (req, res) => {
    try { res.json({ ok: true, ...(await modelo.ultimos(String(req.query.local || '').toUpperCase())) }); } catch (e) { falha(res, e, 'movimentos'); }
  });

  router.post('/api/portaria/registrar', ensureAuth, express.json(), async (req, res) => {
    try {
      const r = await modelo.registrar(req.body, { usuario: usuario(req), ip: ipDoRequest(req) });
      res.status(r.status).json(r);
    } catch (e) { falha(res, e, 'registrar'); }
  });

  router.post('/api/portaria/cancelar', ensureAuth, express.json(), async (req, res) => {
    try {
      const r = await modelo.cancelar(req.body && req.body.id, { usuario: usuario(req), motivo: req.body && req.body.motivo });
      res.status(r.status).json(r);
    } catch (e) { falha(res, e, 'cancelar'); }
  });

  return router;
}

module.exports = { criarRotas, ipDoRequest };
