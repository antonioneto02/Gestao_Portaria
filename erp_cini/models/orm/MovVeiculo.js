'use strict';

const { DataTypes } = require('sequelize');
const { sequelizeGestao, schemaGestao } = require('../../config/sequelize');

// Movimento de veículo na portaria (ENTROU/SAIU por placa). A Carteira (job) lê PLACA, SENTIDO e DT_EVENTO.
const MovVeiculo = sequelizeGestao.define('MovVeiculo', {
  ID:               { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
  PLACA:            { type: DataTypes.STRING(10), allowNull: false },
  SENTIDO:          { type: DataTypes.STRING(6), allowNull: false },
  DT_EVENTO:        { type: DataTypes.DATE },
  TIPO:             { type: DataTypes.STRING(12), allowNull: false, defaultValue: 'CARGA' },
  LOCAL:            { type: DataTypes.STRING(10), allowNull: false },
  NOME:             { type: DataTypes.STRING(200) },
  DOCUMENTO:        { type: DataTypes.STRING(30) },
  OBS:              { type: DataTypes.STRING(500) },
  USUARIO:          { type: DataTypes.STRING(250) },
  IP:               { type: DataTypes.STRING(45) },
  CRIADO_EM:        { type: DataTypes.DATE },
  CANCELADO:        { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
  CANCELADO_POR:    { type: DataTypes.STRING(250) },
  CANCELADO_EM:     { type: DataTypes.DATE },
  CANCELADO_MOTIVO: { type: DataTypes.STRING(200) },
}, {
  tableName:  'MOV_VEICULO',
  schema:     schemaGestao,
  timestamps: false,
});

module.exports = MovVeiculo;
