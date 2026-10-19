/**
 * =========================================================
 *  Escala Solidária · Backend no Google Apps Script
 *  Autor: Italo Bomfim
 * ---------------------------------------------------------
 *  BANCO DE DADOS: esta planilha do Google Sheets
 *    · Aba "Acoes"      → ações/eventos e funções com vagas
 *    · Aba "Inscricoes" → inscrições dos voluntários
 *    · Aba "Historico"  → registro de tudo que os workflows fizeram
 *
 *  WORKFLOWS AUTOMATIZADOS
 *    1. Nova inscrição → verifica vaga → Confirmada ou Lista de espera
 *       → e-mail para o voluntário → e-mail para a coordenação
 *       → alerta quando a função lota.
 *    2. Cancelamento/falta → libera a vaga → promove automaticamente
 *       o primeiro da lista de espera → e-mail "sua vaga foi confirmada".
 *    3. Gatilho diário (8h) → lembrete por e-mail na véspera da ação
 *       → alerta à coordenação sobre ações com poucas inscrições.
 *
 *  COMO PUBLICAR: veja o README.md do projeto.
 * =========================================================
 */

const FUSO = 'America/Sao_Paulo';

const COLUNAS = {
  Acoes: ['id', 'titulo', 'data', 'inicio', 'fim', 'local', 'descricao', 'funcoes', 'status', 'criado_em'],
  Inscricoes: ['protocolo', 'criado_em', 'nome', 'email', 'telefone', 'acao_id', 'acao_titulo', 'acao_data',
    'funcao', 'observacoes', 'status', 'atualizado_em', 'lembrete_enviado'],
  Historico: ['data_hora', 'tipo', 'protocolo', 'descricao']
};

const STATUS = {
  CONFIRMADA: 'Confirmada',
  ESPERA: 'Lista de espera',
  PRESENTE: 'Presente',
  FALTOU: 'Faltou',
  CANCELADA: 'Cancelada'
};
const OCUPAM_VAGA = [STATUS.CONFIRMADA, STATUS.PRESENTE, STATUS.FALTOU];
const ATIVOS = [STATUS.CONFIRMADA, STATUS.ESPERA, STATUS.PRESENTE, STATUS.FALTOU];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* =========================================================
   CONFIGURAÇÃO (execute "configurar" uma vez)
   ========================================================= */

/** Menu dentro da planilha. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Escala Solidária')
    .addItem('Configurar planilha', 'configurar')
    .addItem('Executar rotina diária agora', 'rotinaDiaria')
    .addToUi();
}

/** Cria as abas, os cabeçalhos, ações de exemplo e o gatilho diário. */
function configurar() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(FUSO);

  Object.keys(COLUNAS).forEach((nome) => {
    const aba = ss.getSheetByName(nome) || ss.insertSheet(nome);
    const colunas = COLUNAS[nome];
    aba.getRange(1, 1, aba.getMaxRows(), colunas.length).setNumberFormat('@'); // tudo como texto
    aba.getRange(1, 1, 1, colunas.length)
      .setValues([colunas])
      .setFontWeight('bold')
      .setBackground('#2A1B3D')
      .setFontColor('#FFFFFF');
    aba.setFrozenRows(1);
  });

  // Remove a aba padrão vazia ("Página1"/"Sheet1"), se existir.
  ss.getSheets()
    .filter((aba) => !COLUNAS[aba.getName()] && aba.getLastRow() === 0)
    .forEach((aba) => { if (ss.getSheets().length > 1) ss.deleteSheet(aba); });

  if (ler_('Acoes').length === 0) semearAcoes_();
  instalarGatilho_();
  registrar_('ROTINA', '', 'Planilha configurada e gatilho diário das 8h instalado.');

  try {
    SpreadsheetApp.getUi().alert('Escala Solidária configurada! Agora publique como App da Web (Implantar → Nova implantação).');
  } catch (e) { /* executado fora da planilha */ }
}

function instalarGatilho_() {
  ScriptApp.getProjectTriggers()
    .filter((g) => g.getHandlerFunction() === 'rotinaDiaria')
    .forEach((g) => ScriptApp.deleteTrigger(g));
  ScriptApp.newTrigger('rotinaDiaria').timeBased().everyDays(1).atHour(8).inTimezone(FUSO).create();
}

function semearAcoes_() {
  const sede = 'Sede do Coletivo · Rua das Acácias, 214, Jardim Esperança';
  const exemplos = [
    { titulo: 'Distribuição de cestas básicas', dias: 1, inicio: '08:00', fim: '12:00', local: sede,
      descricao: 'Recebimento, montagem e entrega de 120 cestas para as famílias cadastradas no bairro.',
      funcoes: [{ nome: 'Recepção e cadastro', vagas: 3 }, { nome: 'Montagem de cestas', vagas: 6 }, { nome: 'Entrega e carregamento', vagas: 4 }] },
    { titulo: 'Reforço escolar de sábado', dias: 4, inicio: '09:00', fim: '11:30', local: 'Escola Municipal Paulo Freire · sala 3',
      descricao: 'Apoio em leitura e matemática para crianças do 3º ao 5º ano.',
      funcoes: [{ nome: 'Tutoria de matemática', vagas: 3 }, { nome: 'Tutoria de leitura', vagas: 3 }, { nome: 'Apoio no lanche', vagas: 2 }] },
    { titulo: 'Mutirão de revitalização da praça', dias: 9, inicio: '07:30', fim: '13:00', local: 'Praça da Comunidade · Jardim Esperança',
      descricao: 'Pintura de bancos e muros, plantio de mudas e limpeza geral da praça.',
      funcoes: [{ nome: 'Pintura', vagas: 8 }, { nome: 'Jardinagem', vagas: 5 }, { nome: 'Fotografia e registro', vagas: 1 }] },
    { titulo: 'Campanha do agasalho: triagem', dias: 15, inicio: '14:00', fim: '18:00', local: 'Galpão da Associação de Moradores',
      descricao: 'Separação por tamanho, higienização e organização das roupas doadas.',
      funcoes: [{ nome: 'Triagem de roupas', vagas: 6 }, { nome: 'Organização do estoque', vagas: 3 }] },
    { titulo: 'Volta às Aulas Solidária 2027', dataFixa: '2027-01-23', inicio: '08:30', fim: '12:30', local: 'Centro Comunitário São José · Rua do Campo, 80',
      descricao: 'Arrecadação, triagem de mochilas e montagem de kits de material escolar para crianças em vulnerabilidade.',
      funcoes: [{ nome: 'Triagem de materiais e livros', vagas: 6 }, { nome: 'Montagem e embalagem dos kits', vagas: 8 }, { nome: 'Acolhimento e entrega às famílias', vagas: 4 }] },
    { titulo: 'Mutirão de Plantio Urbano 2027', dataFixa: '2027-02-27', inicio: '07:30', fim: '11:30', local: 'Parque Ecológico do Bairro · Setor Leste',
      descricao: 'Preparo do solo, plantio de mudas nativas e irrigação para revitalização da área verde comunitária.',
      funcoes: [{ nome: 'Preparo do solo e abertura de covas', vagas: 6 }, { nome: 'Plantio e tutoramento de mudas', vagas: 8 }, { nome: 'Apoio na irrigação e registro', vagas: 3 }] }
  ];
  exemplos.forEach((ex) => {
    inserir_('Acoes', {
      id: gerarId_('AC'),
      titulo: ex.titulo,
      data: ex.dataFixa || somarDias_(ex.dias),
      inicio: ex.inicio,
      fim: ex.fim,
      local: ex.local,
      descricao: ex.descricao,
      funcoes: JSON.stringify(ex.funcoes),
      status: 'Aberta',
      criado_em: new Date().toISOString()
    });
  });
}

/**
 * Inscrições de exemplo para demonstrar o painel (executa só uma vez).
 * Usa e-mails @exemplo.org, que nunca recebem e-mail real (ver enviarEmail_).
 */
function semearInscricoes_() {
  if (ler_('Historico').some((h) => h.tipo === 'ROTINA' && h.descricao.indexOf('Inscrições de exemplo') === 0)) {
    return { inseridas: 0, mensagem: 'Exemplos já carregados.' };
  }
  const nomes = ['Ana Paula Souza', 'Marcos Vinícius Lima', 'Juliana Ribeiro', 'Pedro Henrique Alves', 'Fernanda Costa',
    'Rafael Moura', 'Carlos Eduardo Nunes', 'Thiago Santos', 'Bruno Ferreira', 'Diego Rocha', 'Larissa Martins',
    'Camila Oliveira', 'Lucas Pereira', 'Beatriz Gomes', 'Gabriel Carvalho', 'Renata Barbosa', 'Igor Cardoso',
    'Patrícia Mendes', 'Mariana Teixeira', 'Sônia Ramos', 'João Victor Dias', 'Aline Freitas'];
  // [título da ação (início), função, quantidade]
  const plano = [
    ['Distribuição', 'Recepção e cadastro', 2], ['Distribuição', 'Montagem de cestas', 4], ['Distribuição', 'Entrega e carregamento', 5],
    ['Reforço', 'Tutoria de matemática', 2], ['Reforço', 'Tutoria de leitura', 2],
    ['Mutirão', 'Pintura', 3], ['Mutirão', 'Fotografia e registro', 2],
    ['Campanha', 'Triagem de roupas', 2]
  ];
  const acoes = lerAcoes_();
  let n = 0;
  plano.forEach(([titulo, funcao, qtd]) => {
    const acao = acoes.find((a) => a.titulo.indexOf(titulo) === 0);
    if (!acao) return;
    for (let k = 0; k < qtd; k++) {
      const f = funcaoComOcupacao_(acao.id, funcao, ler_('Inscricoes'));
      if (!f) return;
      const nome = nomes[n % nomes.length];
      const partes = nome.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(' ');
      const quando = new Date(Date.now() - (nomes.length - n) * 3 * 3600 * 1000).toISOString();
      const status = f.restantes > 0 ? STATUS.CONFIRMADA : STATUS.ESPERA;
      const insc = {
        protocolo: gerarId_('ES'), criado_em: quando, nome: nome,
        email: partes[0] + '.' + partes[partes.length - 1] + '@exemplo.org',
        telefone: '(71) 9' + String(8100 + n * 37) + '-' + String(1000 + n * 291).slice(-4),
        acao_id: acao.id, acao_titulo: acao.titulo, acao_data: acao.data, funcao: funcao, observacoes: '',
        status: status, atualizado_em: quando, lembrete_enviado: ''
      };
      inserir_('Inscricoes', insc);
      registrar_('INSCRICAO', insc.protocolo, nome + ' se inscreveu em “' + acao.titulo + '” (' + funcao + ') → ' + status + '.');
      n++;
    }
  });
  registrar_('ROTINA', '', 'Inscrições de exemplo carregadas (' + n + ').');
  return { inseridas: n };
}

/* =========================================================
   API (App da Web)
   ========================================================= */

function doGet(e) {
  return responder_(() => {
    const p = (e && e.parameter) || {};
    switch (p.acao) {
      case 'listar':
        return listarAcoes_();
      case 'consultar':
        return consultar_(p.protocolo, p.email);
      default:
        throw erro_('Operação desconhecida.');
    }
  });
}

function doPost(e) {
  return responder_(() => {
    const c = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    switch (c.acao) {
      case 'inscrever':
        return comTrava_(() => inscrever_(c.dados || {}));
      case 'cancelar':
        return comTrava_(() => cancelar_(c.protocolo, c.email));
      case 'painel': // via POST para a senha não ficar registrada em URLs
        exigirChave_(c.chave);
        return painel_();
      case 'atualizarStatus':
        exigirChave_(c.chave);
        return comTrava_(() => atualizarStatus_(c.protocolo, c.status));
      case 'criarAcao':
        exigirChave_(c.chave);
        return comTrava_(() => criarAcao_(c.dados || {}));
      case 'executarRotina':
        exigirChave_(c.chave);
        return comTrava_(() => rotinaDiaria());
      case 'simularRenovacao': // só leitura: mostra o que a rotina faria numa data futura
        exigirChave_(c.chave);
        return renovarAcoes_(texto_(c.data, 10), true);
      case 'semearExemplos':
        exigirChave_(c.chave);
        return comTrava_(() => semearInscricoes_());
      default:
        throw erro_('Operação desconhecida.');
    }
  });
}

function responder_(fn) {
  let saida;
  try {
    saida = { ok: true, dados: fn() };
  } catch (err) {
    saida = { ok: false, erro: err.message, codigo: err.codigo || null };
  }
  return ContentService.createTextOutput(JSON.stringify(saida)).setMimeType(ContentService.MimeType.JSON);
}

/** Impede que duas inscrições simultâneas ocupem a mesma última vaga. */
function comTrava_(fn) {
  const trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try {
    return fn();
  } finally {
    trava.releaseLock();
  }
}

function exigirChave_(chave) {
  const esperada = PropertiesService.getScriptProperties().getProperty('CHAVE_COORDENACAO') ||
    (typeof CHAVE_PADRAO !== 'undefined' ? CHAVE_PADRAO : ''); // definida em Segredo.gs
  if (!esperada) return;
  // Proteção contra força bruta: 10 erros seguidos bloqueiam o painel por 15 minutos.
  const cache = CacheService.getScriptCache();
  const erros = Number(cache.get('senha_erros') || 0);
  if (!chave) throw erro_('Informe a senha da coordenação.', 'CHAVE_INVALIDA'); // não conta como tentativa
  if (erros >= 10) throw erro_('Muitas tentativas de senha. Aguarde 15 minutos e tente novamente.', 'BLOQUEADO');
  if (chave !== esperada) {
    cache.put('senha_erros', String(erros + 1), 900);
    throw erro_('Senha da coordenação incorreta.', 'CHAVE_INVALIDA');
  }
  if (erros) cache.remove('senha_erros');
}

/** Antispam: limite global de inscrições por hora (protege a cota de e-mails). */
function limitarInscricoes_() {
  const cache = CacheService.getScriptCache();
  const total = Number(cache.get('inscricoes_hora') || 0);
  if (total >= 40) throw erro_('Muitas inscrições em pouco tempo. Tente novamente mais tarde.');
  cache.put('inscricoes_hora', String(total + 1), 3600);
}

function erro_(mensagem, codigo) {
  const e = new Error(mensagem);
  e.codigo = codigo || null;
  return e;
}

/* =========================================================
   OPERAÇÕES
   ========================================================= */

function listarAcoes_() {
  return ocupacao_(lerAcoes_(), ler_('Inscricoes'));
}

function painel_() {
  const inscricoes = ler_('Inscricoes').map(semLinha_)
    .sort((a, b) => String(b.criado_em).localeCompare(String(a.criado_em)));
  const historico = ler_('Historico').map(semLinha_).reverse().slice(0, 300);
  return { acoes: ocupacao_(lerAcoes_(), inscricoes), inscricoes, historico };
}

function consultar_(protocolo, email) {
  const insc = buscarInscricao_(protocolo, email);
  const acao = lerAcoes_().find((a) => a.id === insc.acao_id);
  return visaoPublica_(insc, acao, posicaoEspera_(ler_('Inscricoes'), insc));
}

/** WORKFLOW 1: nova inscrição. */
function inscrever_(dados) {
  const nome = texto_(dados.nome, 80);
  const email = texto_(dados.email, 120).toLowerCase();
  const telefone = texto_(dados.telefone, 20);
  const funcao = texto_(dados.funcao, 50);
  const observacoes = texto_(dados.observacoes, 400);

  if (nome.length < 3) throw erro_('Informe o nome completo.');
  if (!EMAIL_RE.test(email)) throw erro_('Informe um e-mail válido.');
  if (telefone.replace(/\D/g, '').length < 10) throw erro_('Informe um WhatsApp com DDD.');
  if (!dados.consentimento) throw erro_('É necessário autorizar o uso dos dados.');
  if (dados.site) throw erro_('Não foi possível concluir a inscrição.'); // campo-armadilha preenchido = robô

  const inscricoes = ler_('Inscricoes');
  const hojeIso = hoje_();
  const doDia = inscricoes.filter((i) => i.email === email && String(i.criado_em).slice(0, 10) === hojeIso).length;
  if (doDia >= 5) throw erro_('Limite de inscrições diárias para este e-mail atingido.');
  limitarInscricoes_();
  const acao = ocupacao_(lerAcoes_(), inscricoes).find((a) => a.id === dados.acao_id);
  if (!acao || acao.status === 'Encerrada' || diasAte_(acao.data) < 0) {
    throw erro_('Esta ação não está mais aberta para inscrições.');
  }
  const f = acao.funcoes.find((x) => x.nome === funcao);
  if (!f) throw erro_('Escolha uma função válida para esta ação.');

  const duplicada = inscricoes.find((i) => i.email === email && i.acao_id === acao.id && ATIVOS.indexOf(i.status) >= 0);
  if (duplicada) throw erro_('Este e-mail já tem uma inscrição ativa nesta ação (protocolo ' + duplicada.protocolo + ').');

  const status = f.restantes > 0 ? STATUS.CONFIRMADA : STATUS.ESPERA;
  const agora = new Date().toISOString();
  const insc = {
    protocolo: gerarId_('ES'),
    criado_em: agora,
    nome: nome,
    email: email,
    telefone: telefone,
    acao_id: acao.id,
    acao_titulo: acao.titulo,
    acao_data: acao.data,
    funcao: funcao,
    observacoes: observacoes,
    status: status,
    atualizado_em: agora,
    lembrete_enviado: ''
  };
  inserir_('Inscricoes', insc);

  const etapas = ['Inscrição gravada no banco de dados (Google Sheets)'];
  registrar_('INSCRICAO', insc.protocolo, nome + ' se inscreveu em “' + acao.titulo + '” (' + funcao + ') → ' + status + '.');

  let posicao = 0;
  if (status === STATUS.CONFIRMADA) {
    etapas.push('Vaga verificada e reservada (' + (f.restantes - 1) + ' restante(s) em ' + funcao + ')');
  } else {
    posicao = f.espera + 1;
    etapas.push('Função lotada: inscrição colocada na lista de espera (posição ' + posicao + ')');
  }

  const enviado = enviarEmail_(email,
    status === STATUS.CONFIRMADA ? 'Inscrição confirmada: ' + acao.titulo : 'Você está na lista de espera: ' + acao.titulo,
    emailVoluntario_(insc, acao, posicao), insc.protocolo);
  etapas.push(enviado ? 'E-mail com o protocolo enviado para ' + email : 'Não foi possível enviar o e-mail (registrado no histórico)');

  enviarEmail_(emailCoordenacao_(), 'Nova inscrição: ' + nome + ' · ' + acao.titulo,
    layoutEmail_('Nova inscrição recebida',
      '<p><strong>' + esc_(nome) + '</strong> se inscreveu em <strong>' + esc_(acao.titulo) + '</strong> (' + esc_(funcao) + ').</p>' +
      '<p>Status: <strong>' + status + '</strong><br>E-mail: ' + esc_(email) + '<br>WhatsApp: ' + esc_(telefone) + '</p>' +
      (observacoes ? '<p>Observações: ' + esc_(observacoes) + '</p>' : '') +
      '<p>Ocupação da função: ' + (f.ocupadas + (status === STATUS.CONFIRMADA ? 1 : 0)) + ' de ' + f.vagas + ' vagas.</p>'),
    insc.protocolo);
  etapas.push('Coordenação notificada da nova inscrição');

  if (status === STATUS.CONFIRMADA && f.restantes - 1 === 0) {
    registrar_('ALERTA', insc.protocolo, 'A função ' + funcao + ' em “' + acao.titulo + '” acabou de lotar.');
    etapas.push('Função lotou: as próximas inscrições irão para a lista de espera');
  }

  return { inscricao: visaoPublica_(insc, acao, posicao), etapas: etapas };
}

/** WORKFLOW 2a: voluntário avisa que não poderá ir. */
function cancelar_(protocolo, email) {
  const insc = buscarInscricao_(protocolo, email);
  if ([STATUS.CONFIRMADA, STATUS.ESPERA].indexOf(insc.status) < 0) throw erro_('Esta inscrição não pode mais ser cancelada.');
  const anterior = insc.status;
  atualizarLinha_('Inscricoes', insc._linha, { status: STATUS.CANCELADA, atualizado_em: new Date().toISOString() });
  insc.status = STATUS.CANCELADA;
  registrar_('CANCELAMENTO', insc.protocolo, insc.nome + ' avisou que não poderá comparecer a “' + insc.acao_titulo + '”.');
  const promovida = anterior === STATUS.CONFIRMADA ? promoverListaDeEspera_(insc.acao_id, insc.funcao) : null;
  const acao = lerAcoes_().find((a) => a.id === insc.acao_id);
  return { inscricao: visaoPublica_(insc, acao, 0), promovida: promovida ? { nome: promovida.nome, funcao: promovida.funcao } : null };
}

/** WORKFLOW 2b: coordenação altera o status (presença, falta, cancelamento...). */
function atualizarStatus_(protocolo, status) {
  if (Object.keys(STATUS).map((k) => STATUS[k]).indexOf(status) < 0) throw erro_('Status inválido.');
  const inscricoes = ler_('Inscricoes');
  const insc = inscricoes.find((i) => i.protocolo === protocolo);
  if (!insc) throw erro_('Inscrição não encontrada.');
  const anterior = insc.status;
  if (anterior === status) return { inscricao: semLinha_(insc), promovida: null };

  if (OCUPAM_VAGA.indexOf(status) >= 0 && OCUPAM_VAGA.indexOf(anterior) < 0) {
    const f = funcaoComOcupacao_(insc.acao_id, insc.funcao, inscricoes);
    if (!f || f.restantes <= 0) throw erro_('Não há vaga livre em ' + insc.funcao + '. Libere uma vaga antes de confirmar.');
  }

  atualizarLinha_('Inscricoes', insc._linha, { status: status, atualizado_em: new Date().toISOString() });
  insc.status = status;
  registrar_('STATUS', protocolo, 'Status de ' + insc.nome + ' alterado de “' + anterior + '” para “' + status + '”.');

  if (status === STATUS.CONFIRMADA && anterior === STATUS.ESPERA) {
    const acao = lerAcoes_().find((a) => a.id === insc.acao_id);
    enviarEmail_(insc.email, 'Sua vaga foi confirmada: ' + insc.acao_titulo, emailVoluntario_(insc, acao, 0), protocolo);
  }

  const liberouVaga = OCUPAM_VAGA.indexOf(anterior) >= 0 && OCUPAM_VAGA.indexOf(status) < 0;
  const promovida = liberouVaga ? promoverListaDeEspera_(insc.acao_id, insc.funcao) : null;
  return { inscricao: semLinha_(insc), promovida: promovida ? semLinha_(promovida) : null };
}

/** Promove o primeiro da fila quando uma vaga é liberada. */
function promoverListaDeEspera_(acaoId, funcao) {
  const inscricoes = ler_('Inscricoes');
  const f = funcaoComOcupacao_(acaoId, funcao, inscricoes);
  if (!f || f.restantes <= 0) return null;
  const proximo = inscricoes
    .filter((i) => i.acao_id === acaoId && i.funcao === funcao && i.status === STATUS.ESPERA)
    .sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)))[0];
  if (!proximo) return null;

  atualizarLinha_('Inscricoes', proximo._linha, { status: STATUS.CONFIRMADA, atualizado_em: new Date().toISOString() });
  proximo.status = STATUS.CONFIRMADA;
  registrar_('PROMOCAO', proximo.protocolo, 'Vaga liberada em ' + funcao + ': ' + proximo.nome + ' saiu da lista de espera e foi confirmado(a) automaticamente.');
  const acao = lerAcoes_().find((a) => a.id === acaoId);
  enviarEmail_(proximo.email, 'Abriu uma vaga! Sua inscrição foi confirmada: ' + proximo.acao_titulo, emailVoluntario_(proximo, acao, 0), proximo.protocolo);
  return proximo;
}

function criarAcao_(dados) {
  const acao = {
    titulo: texto_(dados.titulo, 80),
    data: texto_(dados.data, 10),
    inicio: texto_(dados.inicio, 5),
    fim: texto_(dados.fim, 5),
    local: texto_(dados.local, 120),
    descricao: texto_(dados.descricao, 300),
    funcoes: (dados.funcoes || [])
      .map((f) => ({ nome: texto_(f.nome, 50), vagas: Math.floor(Number(f.vagas)) }))
      .filter((f) => f.nome)
  };
  if (acao.titulo.length < 3) throw erro_('Informe o título da ação.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(acao.data) || diasAte_(acao.data) < 0) throw erro_('Escolha uma data de hoje em diante.');
  if (!acao.inicio || !acao.fim || acao.fim <= acao.inicio) throw erro_('O horário de término precisa ser depois do início.');
  if (acao.local.length < 3) throw erro_('Informe o local da ação.');
  if (!acao.funcoes.length) throw erro_('Cadastre pelo menos uma função.');
  if (acao.funcoes.some((f) => !(f.vagas >= 1 && f.vagas <= 200))) throw erro_('Cada função precisa ter entre 1 e 200 vagas.');

  acao.id = gerarId_('AC');
  acao.status = 'Aberta';
  acao.criado_em = new Date().toISOString();
  inserir_('Acoes', Object.assign({}, acao, { funcoes: JSON.stringify(acao.funcoes) }));
  const total = acao.funcoes.reduce((t, f) => t + f.vagas, 0);
  registrar_('NOVA_ACAO', '', 'Nova ação publicada: “' + acao.titulo + '” em ' + formatarData_(acao.data) + ' com ' + total + ' vagas.');
  return { acao: acao };
}

/** WORKFLOW 3: roda todo dia às 8h (gatilho) ou pelo botão "Executar lembretes". */
function rotinaDiaria() {
  const renovacao = renovarAcoes_(); // encerra ações passadas e agenda as próximas edições
  const amanha = somarDias_(1);
  const inscricoes = ler_('Inscricoes');
  const acoes = lerAcoes_();
  let lembretes = 0;

  inscricoes.forEach((i) => {
    if (i.status === STATUS.CONFIRMADA && i.acao_data === amanha && i.lembrete_enviado !== 'sim') {
      const acao = acoes.find((a) => a.id === i.acao_id);
      const ok = enviarEmail_(i.email, 'Lembrete: amanhã tem ' + i.acao_titulo,
        layoutEmail_('Te esperamos amanhã!',
          '<p>Olá, ' + esc_(primeiroNome_(i.nome)) + '! Passando para lembrar da sua participação:</p>' +
          resumoEmail_(i, acao) +
          '<p>Se não puder ir, acesse “Minha inscrição” no site e libere sua vaga para outra pessoa. Obrigado!</p>'),
        i.protocolo);
      if (ok) {
        atualizarLinha_('Inscricoes', i._linha, { lembrete_enviado: 'sim' });
        lembretes += 1;
      }
    }
  });

  let alertas = 0;
  const avisos = [];
  ocupacao_(acoes, inscricoes).forEach((a) => {
    const dias = diasAte_(a.data);
    if (dias >= 0 && dias <= 3 && a.vagas && a.ocupadas / a.vagas < 0.5) {
      alertas += 1;
      avisos.push('<li><strong>' + esc_(a.titulo) + '</strong> (' + formatarData_(a.data) + '): ' + a.ocupadas + ' de ' + a.vagas + ' vagas preenchidas.</li>');
      registrar_('ALERTA', '', 'Alerta à coordenação: “' + a.titulo + '” acontece em ' + dias + ' dia(s) e só tem ' + a.ocupadas + ' de ' + a.vagas + ' vagas preenchidas.');
    }
  });
  if (avisos.length) {
    enviarEmail_(emailCoordenacao_(), 'Atenção: ações com poucas inscrições',
      layoutEmail_('Ações precisando de voluntários', '<ul>' + avisos.join('') + '</ul><p>Que tal divulgar novamente nos grupos?</p>'), '');
  }

  registrar_('ROTINA', '', 'Rotina diária executada: ' + lembretes + ' lembrete(s) enviado(s), ' + alertas + ' alerta(s), ' +
    renovacao.encerradas + ' ação(ões) encerrada(s), ' + renovacao.criadas + ' nova(s) edição(ões) agendada(s).');
  return { lembretes: lembretes, alertas: alertas, encerradas: renovacao.encerradas, criadas: renovacao.criadas };
}

/** Intervalo, em dias, entre as edições das ações recorrentes do coletivo. */
const RECORRENCIA = {
  'Distribuição de cestas básicas': 14,
  'Reforço escolar de sábado': 7,
  'Mutirão de revitalização da praça': 28,
  'Campanha do agasalho: triagem': 28
};

/**
 * WORKFLOW 4: ações recorrentes (roda dentro da rotina diária).
 * 1. Encerra as ações cuja data já passou.
 * 2. Registra presença/falta dos voluntários de exemplo (@exemplo.org).
 * 3. Agenda a próxima edição das ações recorrentes, com as mesmas funções e vagas.
 * @param {string=} referencia data "hoje" (yyyy-MM-dd); padrão: hoje.
 * @param {boolean=} simular se true, só descreve o que faria, sem gravar nada.
 */
function renovarAcoes_(referencia, simular) {
  const hoje = referencia || hoje_();
  const agora = new Date().toISOString();
  const plano = [];
  const fazer = (descricao, acao) => { plano.push(descricao); if (!simular) acao(); };
  const acoes = lerAcoes_();
  const inscricoes = ler_('Inscricoes');
  const resumo = { encerradas: 0, criadas: 0 };

  acoes.forEach((acao) => {
    if (acao.status === 'Encerrada' || diasEntre_(hoje, acao.data) >= 0) return;

    fazer('Encerrar “' + acao.titulo + '” de ' + formatarData_(acao.data), () => {
      atualizarLinha_('Acoes', acao._linha, { status: 'Encerrada' });
      registrar_('ROTINA', '', 'Ação “' + acao.titulo + '” de ' + formatarData_(acao.data) + ' encerrada.');
    });
    resumo.encerradas += 1;

    const exemplos = inscricoes.filter((i) => i.acao_id === acao.id && /@exemplo\.org$/i.test(i.email) &&
      [STATUS.CONFIRMADA, STATUS.ESPERA, STATUS.PRESENTE, STATUS.FALTOU].indexOf(i.status) >= 0);
    exemplos.forEach((i, k) => {
      if (i.status !== STATUS.CONFIRMADA) return;
      const status = k % 6 === 5 ? STATUS.FALTOU : STATUS.PRESENTE;
      fazer('Marcar ' + i.nome + ' como ' + status, () =>
        atualizarLinha_('Inscricoes', i._linha, { status: status, atualizado_em: agora }));
    });

    const intervalo = RECORRENCIA[acao.titulo];
    if (!intervalo) return;
    let proxima = acao.data;
    do { proxima = somarDiasIso_(proxima, intervalo); } while (diasEntre_(hoje, proxima) < 2);
    if (acoes.some((a) => a.titulo === acao.titulo && a.data === proxima)) return; // já agendada

    const nova = {
      id: gerarId_('AC'), titulo: acao.titulo, data: proxima, inicio: acao.inicio, fim: acao.fim,
      local: acao.local, descricao: acao.descricao, funcoes: JSON.stringify(acao.funcoes),
      status: 'Aberta', criado_em: agora
    };
    fazer('Agendar próxima edição de “' + acao.titulo + '” para ' + formatarData_(proxima) +
      ' com ' + exemplos.length + ' voluntário(s) de exemplo', () => {
      inserir_('Acoes', nova);
      const ocupadas = {};
      exemplos.forEach((i, k) => {
        const f = acao.funcoes.find((x) => x.nome === i.funcao);
        if (!f) return;
        ocupadas[f.nome] = ocupadas[f.nome] || 0;
        const status = ocupadas[f.nome] < Number(f.vagas) ? STATUS.CONFIRMADA : STATUS.ESPERA;
        if (status === STATUS.CONFIRMADA) ocupadas[f.nome] += 1;
        const quando = new Date(Date.now() - (exemplos.length - k) * 2 * 3600 * 1000).toISOString();
        inserir_('Inscricoes', {
          protocolo: gerarId_('ES'), criado_em: quando, nome: i.nome, email: i.email, telefone: i.telefone,
          acao_id: nova.id, acao_titulo: nova.titulo, acao_data: nova.data, funcao: i.funcao, observacoes: '',
          status: status, atualizado_em: quando, lembrete_enviado: ''
        });
      });
      registrar_('ROTINA', '', 'Próxima edição de “' + nova.titulo + '” agendada para ' + formatarData_(proxima) + ' (ação recorrente).');
    });
    resumo.criadas += 1;
  });

  if (simular) resumo.plano = plano;
  return resumo;
}

/* =========================================================
   REGRAS DE NEGÓCIO
   ========================================================= */

function ocupacao_(acoes, inscricoes) {
  return acoes.map((acao) => {
    const funcoes = acao.funcoes.map((f) => {
      const daFuncao = inscricoes.filter((i) => i.acao_id === acao.id && i.funcao === f.nome);
      const vagas = Number(f.vagas) || 0;
      const ocupadas = daFuncao.filter((i) => OCUPAM_VAGA.indexOf(i.status) >= 0).length;
      const espera = daFuncao.filter((i) => i.status === STATUS.ESPERA).length;
      return { nome: f.nome, vagas: vagas, ocupadas: ocupadas, espera: espera, restantes: Math.max(0, vagas - ocupadas) };
    });
    const soma = (campo) => funcoes.reduce((t, f) => t + f[campo], 0);
    const saida = semLinha_(acao);
    saida.funcoes = funcoes;
    saida.vagas = soma('vagas');
    saida.ocupadas = soma('ocupadas');
    saida.espera = soma('espera');
    saida.restantes = soma('restantes');
    return saida;
  });
}

function funcaoComOcupacao_(acaoId, funcao, inscricoes) {
  const acao = ocupacao_(lerAcoes_(), inscricoes).find((a) => a.id === acaoId);
  return acao ? acao.funcoes.find((f) => f.nome === funcao) : null;
}

function posicaoEspera_(inscricoes, insc) {
  if (insc.status !== STATUS.ESPERA) return 0;
  const fila = inscricoes
    .filter((i) => i.acao_id === insc.acao_id && i.funcao === insc.funcao && i.status === STATUS.ESPERA)
    .sort((a, b) => String(a.criado_em).localeCompare(String(b.criado_em)));
  return fila.findIndex((i) => i.protocolo === insc.protocolo) + 1;
}

function buscarInscricao_(protocolo, email) {
  const p = String(protocolo || '').trim().toUpperCase();
  const e = String(email || '').trim().toLowerCase();
  const insc = ler_('Inscricoes').find((i) => String(i.protocolo).toUpperCase() === p && String(i.email).toLowerCase() === e);
  if (!insc) throw erro_('Inscrição não encontrada. Confira o protocolo e o e-mail informados.');
  return insc;
}

function visaoPublica_(insc, acao, posicao) {
  return {
    protocolo: insc.protocolo,
    nome: insc.nome,
    acao_id: insc.acao_id,
    acao_titulo: insc.acao_titulo,
    acao_data: insc.acao_data,
    funcao: insc.funcao,
    status: insc.status,
    local: acao ? acao.local : '',
    inicio: acao ? acao.inicio : '',
    fim: acao ? acao.fim : '',
    posicao_espera: posicao || 0
  };
}

/* =========================================================
   E-MAILS
   ========================================================= */

function emailCoordenacao_() {
  return PropertiesService.getScriptProperties().getProperty('EMAIL_COORDENACAO') || Session.getEffectiveUser().getEmail();
}

function enviarEmail_(para, assunto, html, protocolo) {
  if (!para) return false;
  if (/@exemplo\.org$/i.test(para)) { // dados de exemplo: não envia e-mail real
    registrar_('EMAIL', protocolo, 'E-mail “' + assunto + '” para ' + para + ' (exemplo, não enviado).');
    return true;
  }
  try {
    MailApp.sendEmail({ to: para, subject: assunto, htmlBody: html, name: 'Escala Solidária' });
    registrar_('EMAIL', protocolo, 'E-mail “' + assunto + '” enviado para ' + para + '.');
    return true;
  } catch (err) {
    registrar_('ALERTA', protocolo, 'Falha ao enviar e-mail para ' + para + ': ' + err.message);
    return false;
  }
}

function emailVoluntario_(insc, acao, posicao) {
  const confirmada = insc.status === STATUS.CONFIRMADA;
  const abertura = confirmada
    ? '<p>Olá, ' + esc_(primeiroNome_(insc.nome)) + '! Sua vaga está <strong>confirmada</strong>. Obrigado por fazer parte!</p>'
    : '<p>Olá, ' + esc_(primeiroNome_(insc.nome)) + '! A função escolhida está lotada e você está na <strong>lista de espera (posição ' + posicao + ')</strong>. Se uma vaga abrir, você será confirmado(a) automaticamente e avisado(a) por e-mail.</p>';
  return layoutEmail_(confirmada ? 'Inscrição confirmada!' : 'Você está na lista de espera',
    abertura + resumoEmail_(insc, acao) +
    '<p>Guarde seu protocolo. Com ele você acompanha a inscrição ou libera a vaga em “Minha inscrição”.</p>');
}

function resumoEmail_(insc, acao) {
  const linha = (rotulo, valor) =>
    '<tr><td style="padding:6px 12px;color:#6b5f7a">' + rotulo + '</td><td style="padding:6px 12px;font-weight:600">' + esc_(valor) + '</td></tr>';
  return '<table style="border-collapse:collapse;background:#fbf7f2;border-radius:12px;margin:16px 0">' +
    linha('Protocolo', insc.protocolo) +
    linha('Ação', insc.acao_titulo) +
    linha('Data', formatarData_(insc.acao_data) + (acao ? ', ' + acao.inicio + ' às ' + acao.fim : '')) +
    linha('Local', acao ? acao.local : '') +
    linha('Função', insc.funcao) +
    linha('Status', insc.status) +
    '</table>';
}

/** Os estilos inline aqui são exigência dos clientes de e-mail (Gmail não lê CSS externo). */
function layoutEmail_(titulo, corpo) {
  return '<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#2e2440">' +
    '<div style="background:#2A1B3D;color:#fff;padding:20px 24px;border-radius:16px 16px 0 0">' +
    '<strong style="font-size:18px">Escala Solidária</strong></div>' +
    '<div style="border:1px solid #ebe1d6;border-top:0;padding:24px;border-radius:0 0 16px 16px">' +
    '<h2 style="margin-top:0;color:#2A1B3D">' + esc_(titulo) + '</h2>' + corpo +
    '<p style="color:#6b5f7a;font-size:12px;margin-top:24px">Mensagem automática · Coletivo Mãos Dadas</p>' +
    '</div></div>';
}

/* =========================================================
   ACESSO À PLANILHA
   ========================================================= */

function aba_(nome) {
  const aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
  if (!aba) throw erro_('A planilha ainda não foi configurada. Execute a função "configurar" no Apps Script.');
  return aba;
}

/** Lê uma aba e devolve uma lista de objetos (com o número da linha em _linha). */
function ler_(nome) {
  const valores = aba_(nome).getDataRange().getValues();
  const cabecalho = valores.shift() || [];
  return valores
    .map((linha, i) => {
      const obj = { _linha: i + 2 };
      cabecalho.forEach((coluna, j) => { obj[coluna] = normalizarCelula_(coluna, linha[j]); });
      return obj;
    })
    .filter((obj) => cabecalho.some((c) => obj[c] !== ''));
}

function lerAcoes_() {
  return ler_('Acoes').map((a) => {
    let funcoes = [];
    try { funcoes = JSON.parse(a.funcoes || '[]'); } catch (e) { funcoes = []; }
    a.funcoes = funcoes;
    return a;
  });
}

function inserir_(nome, obj) {
  aba_(nome).appendRow(COLUNAS[nome].map((c) => seguro_(obj[c])));
}

function atualizarLinha_(nome, linha, campos) {
  const aba = aba_(nome);
  Object.keys(campos).forEach((campo) => {
    const coluna = COLUNAS[nome].indexOf(campo) + 1;
    if (coluna > 0) aba.getRange(linha, coluna).setValue(seguro_(campos[campo]));
  });
}

function registrar_(tipo, protocolo, descricao) {
  inserir_('Historico', { data_hora: new Date().toISOString(), tipo: tipo, protocolo: protocolo || '', descricao: descricao });
}

/** Garante que datas/horas voltem sempre como texto no formato esperado. */
function normalizarCelula_(coluna, valor) {
  if (valor instanceof Date) {
    if (coluna === 'data' || coluna === 'acao_data') return Utilities.formatDate(valor, FUSO, 'yyyy-MM-dd');
    if (coluna === 'inicio' || coluna === 'fim') return Utilities.formatDate(valor, FUSO, 'HH:mm');
    return valor.toISOString();
  }
  return valor === null || valor === undefined ? '' : String(valor);
}

/** Evita injeção de fórmulas na planilha (valores começando com = + - @). */
function seguro_(valor) {
  const s = valor === null || valor === undefined ? '' : String(valor);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function semLinha_(obj) {
  const copia = Object.assign({}, obj);
  delete copia._linha;
  return copia;
}

/* =========================================================
   UTILIDADES
   ========================================================= */

function texto_(valor, max) {
  return String(valor === null || valor === undefined ? '' : valor).trim().slice(0, max || 200);
}

function gerarId_(prefixo) {
  return prefixo + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 7).toUpperCase();
}

function hoje_() {
  return Utilities.formatDate(new Date(), FUSO, 'yyyy-MM-dd');
}

function somarDias_(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return Utilities.formatDate(d, FUSO, 'yyyy-MM-dd');
}

function diasAte_(iso) {
  return diasEntre_(hoje_(), iso);
}

/** Diferença em dias entre duas datas yyyy-MM-dd (b - a). */
function diasEntre_(a, b) {
  const paraUtc = (s) => { const p = String(s).split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); };
  return Math.round((paraUtc(b) - paraUtc(a)) / 86400000);
}

/** Soma n dias a uma data yyyy-MM-dd. */
function somarDiasIso_(iso, n) {
  const p = String(iso).split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2] + n, 12)), 'UTC', 'yyyy-MM-dd');
}

function formatarData_(iso) {
  const p = String(iso).split('-');
  return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso;
}

function primeiroNome_(nome) {
  return String(nome || '').trim().split(/\s+/)[0];
}

function esc_(valor) {
  return String(valor === null || valor === undefined ? '' : valor)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
