/*
  E7 - Portaria por placa: tabela gestao_portaria.dbo.MOV_VEICULO (SQL Server).
  Idempotente: pode rodar mais de uma vez. Aplicar com o banco gestao_portaria (Eveo, mesmo SQL Server do p2510).
  Contrato lido pelo job da Carteira: PLACA, SENTIDO ('ENTROU'|'SAIU'), DT_EVENTO (datetime, hora do servidor de banco).
  Correcao de lancamento = CANCELAR e relancar (CANCELADO = 1); nunca apagar.
*/
USE gestao_portaria;
GO

IF OBJECT_ID(N'dbo.MOV_VEICULO', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.MOV_VEICULO (
    ID               int IDENTITY(1,1) NOT NULL,
    PLACA            varchar(10)   NOT NULL,   -- maiuscula, sem hifen e sem espaco
    SENTIDO          varchar(6)    NOT NULL,   -- ENTROU | SAIU
    DT_EVENTO        datetime      NOT NULL CONSTRAINT DF_MOV_VEICULO_DT_EVENTO DEFAULT (GETDATE()),
    TIPO             varchar(12)   NOT NULL CONSTRAINT DF_MOV_VEICULO_TIPO DEFAULT ('CARGA'),  -- CARGA (carga/entrega) | FORNECEDOR | VISITANTE | OUTRO
    [LOCAL]          varchar(10)   NOT NULL,   -- MATRIZ | GUATUPE (portarias fisicas diferentes; arm. 04 = Matriz, arm. 16 = Guatupe)
    NOME             nvarchar(200) NULL,       -- nome/empresa (opcional)
    DOCUMENTO        varchar(30)   NULL,       -- documento (opcional)
    OBS              nvarchar(500) NULL,
    USUARIO          nvarchar(250) NULL,       -- login Protheus de quem registrou
    IP               varchar(45)   NULL,
    CRIADO_EM        datetime      NOT NULL CONSTRAINT DF_MOV_VEICULO_CRIADO_EM DEFAULT (GETDATE()),
    CANCELADO        bit           NOT NULL CONSTRAINT DF_MOV_VEICULO_CANCELADO DEFAULT (0),
    CANCELADO_POR    nvarchar(250) NULL,
    CANCELADO_EM     datetime      NULL,
    CANCELADO_MOTIVO nvarchar(200) NULL,
    CONSTRAINT PK_MOV_VEICULO PRIMARY KEY CLUSTERED (ID),
    CONSTRAINT CK_MOV_VEICULO_SENTIDO CHECK (SENTIDO IN ('ENTROU', 'SAIU')),
    CONSTRAINT CK_MOV_VEICULO_TIPO    CHECK (TIPO IN ('CARGA', 'FORNECEDOR', 'VISITANTE', 'OUTRO')),
    CONSTRAINT CK_MOV_VEICULO_LOCAL   CHECK ([LOCAL] IN ('MATRIZ', 'GUATUPE')),
    CONSTRAINT CK_MOV_VEICULO_PLACA   CHECK (LEN(PLACA) >= 5 AND PLACA NOT LIKE '%[^A-Z0-9]%' COLLATE Latin1_General_BIN),
    CONSTRAINT CK_MOV_VEICULO_CANCEL  CHECK (CANCELADO = 0 OR (CANCELADO_POR IS NOT NULL AND CANCELADO_EM IS NOT NULL))
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_MOV_VEICULO_PLACA_DT' AND object_id = OBJECT_ID(N'dbo.MOV_VEICULO'))
  CREATE NONCLUSTERED INDEX IX_MOV_VEICULO_PLACA_DT ON dbo.MOV_VEICULO (PLACA, DT_EVENTO) INCLUDE (SENTIDO, [LOCAL], TIPO, CANCELADO);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_MOV_VEICULO_DT' AND object_id = OBJECT_ID(N'dbo.MOV_VEICULO'))
  CREATE NONCLUSTERED INDEX IX_MOV_VEICULO_DT ON dbo.MOV_VEICULO (DT_EVENTO);
GO
