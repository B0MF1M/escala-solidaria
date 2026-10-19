/* =========================================================
   Escala Solidária · Lógica da aplicação
   Autor: Italo Bomfim

   Organização do arquivo:
   1. Constantes e utilidades
   2. Regras de negócio compartilhadas (ocupação de vagas)
   3. Camada de dados
      3a. ApiRemota  → Google Apps Script + Google Sheets
      3b. ApiLocal   → modo demonstração (localStorage),
                       reproduz os mesmos workflows
   4. Interface: rotas, agenda, inscrição, consulta,
      painel da coordenação, diálogo e notificações
   ========================================================= */
(() => {
  'use strict';

  /* ---------------------------------------------------------
     1. CONSTANTES E UTILIDADES
     --------------------------------------------------------- */
  const CONFIG = window.ESCALA_CONFIG || {};
  const MODO_REMOTO = /^https:\/\/script\.google(usercontent)?\.com\//.test(CONFIG.apiUrl || '');

  const STATUS = {
    CONFIRMADA: 'Confirmada',
    ESPERA: 'Lista de espera',
    PRESENTE: 'Presente',
    FALTOU: 'Faltou',
    CANCELADA: 'Cancelada'
  };
  /** Status que ocupam uma vaga na função. */
  const OCUPAM_VAGA = [STATUS.CONFIRMADA, STATUS.PRESENTE, STATUS.FALTOU];
  /** Status considerados "inscrição ativa" (evita inscrição duplicada). */
  const ATIVOS = [STATUS.CONFIRMADA, STATUS.ESPERA, STATUS.PRESENTE, STATUS.FALTOU];
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  const $ = (seletor, raiz = document) => raiz.querySelector(seletor);
  const $$ = (seletor, raiz = document) => [...raiz.querySelectorAll(seletor)];

  const esc = (valor) => String(valor ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const pad = (n) => String(n).padStart(2, '0');
  const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hoje = () => isoLocal(new Date());
  const somarDias = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoLocal(d); };
  const paraData = (iso) => new Date(`${iso}T12:00:00`);
  const diasAte = (iso) => Math.round((paraData(iso) - paraData(hoje())) / 86400000);
  const fmtData = (iso, opcoes = { day: '2-digit', month: '2-digit' }) =>
    new Intl.DateTimeFormat('pt-BR', opcoes).format(paraData(iso));
  const fmtDataLonga = (iso) => fmtData(iso, { weekday: 'long', day: 'numeric', month: 'long' });
  const fmtDataHora = (iso) => new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
  }).format(new Date(iso));
  const normalizar = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const limpar = (s, max = 200) => String(s ?? '').trim().slice(0, max);
  const primeiroNome = (nome) => String(nome || '').trim().split(/\s+/)[0];
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
  const classeStatus = (s) => `status status-${normalizar(s).replace(/\s+/g, '-')}`;
  const quandoTexto = (dias) => (dias === 0 ? 'hoje' : dias === 1 ? 'amanhã' : dias < 0 ? `há ${-dias} dias` : `em ${dias} dias`);
  const gerarId = (prefixo) => {
    const tempo = Date.now().toString(36).slice(-4).toUpperCase();
    const sorte = Math.random().toString(36).slice(2, 5).toUpperCase().padEnd(3, '0');
    return `${prefixo}-${tempo}${sorte}`;
  };

  class ErroApi extends Error {
    constructor(mensagem, codigo = null) {
      super(mensagem);
      this.codigo = codigo;
    }
  }

  /* ---------------------------------------------------------
     2. REGRAS DE NEGÓCIO COMPARTILHADAS
     --------------------------------------------------------- */

  /** Calcula vagas ocupadas, restantes e fila de espera de cada ação e função. */
  function calcularOcupacao(acoes, inscricoes) {
    return acoes.map((acao) => {
      const funcoes = acao.funcoes.map((f) => {
        const daFuncao = inscricoes.filter((i) => i.acao_id === acao.id && i.funcao === f.nome);
        const vagas = Number(f.vagas) || 0;
        const ocupadas = daFuncao.filter((i) => OCUPAM_VAGA.includes(i.status)).length;
        const espera = daFuncao.filter((i) => i.status === STATUS.ESPERA).length;
        return { nome: f.nome, vagas, ocupadas, espera, restantes: Math.max(0, vagas - ocupadas) };
      });
      const soma = (campo) => funcoes.reduce((total, f) => total + f[campo], 0);
      return {
        ...acao,
        funcoes,
        vagas: soma('vagas'),
        ocupadas: soma('ocupadas'),
        espera: soma('espera'),
        restantes: soma('restantes')
      };
    });
  }

  /** Visão pública de uma inscrição (sem e-mail/telefone). */
  function visaoPublica(insc, acao, posicao = 0) {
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
      posicao_espera: posicao
    };
  }

  /* ---------------------------------------------------------
     3a. API REMOTA (Google Apps Script + Google Sheets)
     --------------------------------------------------------- */
  const ApiRemota = {
    chave() {
      return sessionStorage.getItem('escala-chave') || '';
    },
    async tratar(resposta) {
      if (!resposta.ok) throw new ErroApi(`Falha de comunicação com o servidor (${resposta.status}).`);
      const json = await resposta.json();
      if (!json.ok) throw new ErroApi(json.erro || 'Erro desconhecido.', json.codigo);
      return json.dados;
    },
    async get(parametros) {
      const url = new URL(CONFIG.apiUrl);
      Object.entries(parametros).forEach(([k, v]) => url.searchParams.set(k, v ?? ''));
      return this.tratar(await fetch(url, { method: 'GET', redirect: 'follow' }));
    },
    async post(corpo) {
      // "text/plain" evita a requisição de pré-verificação (CORS) que o Apps Script não responde.
      return this.tratar(await fetch(CONFIG.apiUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(corpo)
      }));
    },
    listarAcoes() { return this.get({ acao: 'listar' }); },
    inscrever(dados) { return this.post({ acao: 'inscrever', dados }); },
    consultar(protocolo, email) { return this.get({ acao: 'consultar', protocolo, email }); },
    cancelar(protocolo, email) { return this.post({ acao: 'cancelar', protocolo, email }); },
    painel() { return this.post({ acao: 'painel', chave: this.chave() }); }, // POST: a senha não aparece na URL
    atualizarStatus(protocolo, status) { return this.post({ acao: 'atualizarStatus', protocolo, status, chave: this.chave() }); },
    criarAcao(dados) { return this.post({ acao: 'criarAcao', dados, chave: this.chave() }); },
    executarRotina() { return this.post({ acao: 'executarRotina', chave: this.chave() }); }
  };

  /* ---------------------------------------------------------
     3b. API LOCAL (modo demonstração)
     Reproduz no navegador os mesmos workflows do Apps Script.
     --------------------------------------------------------- */
  const ApiLocal = {
    CHAVE: 'escala-solidaria:dados:v1',

    ler() {
      try {
        const db = JSON.parse(localStorage.getItem(this.CHAVE));
        if (db && Array.isArray(db.acoes)) return db;
      } catch (e) { /* dados corrompidos: recria abaixo */ }
      const novo = dadosDeExemplo();
      this.salvar(novo);
      return novo;
    },
    salvar(db) {
      localStorage.setItem(this.CHAVE, JSON.stringify(db));
    },
    restaurar() {
      localStorage.removeItem(this.CHAVE);
    },
    /** Simula a latência de rede para a experiência ficar parecida com a real. */
    atraso(ms = 300) {
      return new Promise((r) => setTimeout(r, ms));
    },
    registrar(db, tipo, protocolo, descricao) {
      db.historico.unshift({ data_hora: new Date().toISOString(), tipo, protocolo: protocolo || '', descricao });
      db.historico = db.historico.slice(0, 300);
    },
    posicaoEspera(db, insc) {
      if (insc.status !== STATUS.ESPERA) return 0;
      const fila = db.inscricoes
        .filter((i) => i.acao_id === insc.acao_id && i.funcao === insc.funcao && i.status === STATUS.ESPERA)
        .sort((a, b) => a.criado_em.localeCompare(b.criado_em));
      return fila.findIndex((i) => i.protocolo === insc.protocolo) + 1;
    },
    funcaoComOcupacao(db, acaoId, funcao) {
      const acao = calcularOcupacao(db.acoes, db.inscricoes).find((a) => a.id === acaoId);
      return acao ? acao.funcoes.find((f) => f.nome === funcao) : null;
    },

    /** WORKFLOW: quando uma vaga é liberada, promove o primeiro da lista de espera. */
    promoverListaDeEspera(db, acaoId, funcao) {
      const f = this.funcaoComOcupacao(db, acaoId, funcao);
      if (!f || f.restantes <= 0) return null;
      const proximo = db.inscricoes
        .filter((i) => i.acao_id === acaoId && i.funcao === funcao && i.status === STATUS.ESPERA)
        .sort((a, b) => a.criado_em.localeCompare(b.criado_em))[0];
      if (!proximo) return null;
      proximo.status = STATUS.CONFIRMADA;
      proximo.atualizado_em = new Date().toISOString();
      this.registrar(db, 'PROMOCAO', proximo.protocolo,
        `Vaga liberada em ${funcao}: ${proximo.nome} saiu da lista de espera e foi confirmado(a) automaticamente.`);
      this.registrar(db, 'EMAIL', proximo.protocolo,
        `E-mail “Sua vaga foi confirmada” enviado para ${proximo.email} (simulado).`);
      return { ...proximo };
    },

    async listarAcoes() {
      await this.atraso();
      const db = this.ler();
      return calcularOcupacao(db.acoes, db.inscricoes);
    },

    /** WORKFLOW PRINCIPAL: nova inscrição. */
    async inscrever(dados) {
      await this.atraso(700);
      const db = this.ler();
      const nome = limpar(dados.nome, 80);
      const email = limpar(dados.email, 120).toLowerCase();
      const telefone = limpar(dados.telefone, 20);
      const funcao = limpar(dados.funcao, 50);
      const observacoes = limpar(dados.observacoes, 400);

      if (nome.length < 3) throw new ErroApi('Informe o nome completo.');
      if (!EMAIL_RE.test(email)) throw new ErroApi('Informe um e-mail válido.');
      if (telefone.replace(/\D/g, '').length < 10) throw new ErroApi('Informe um WhatsApp com DDD.');
      if (!dados.consentimento) throw new ErroApi('É necessário autorizar o uso dos dados.');

      const acao = calcularOcupacao(db.acoes, db.inscricoes).find((a) => a.id === dados.acao_id);
      if (!acao || acao.status === 'Encerrada' || diasAte(acao.data) < 0) {
        throw new ErroApi('Esta ação não está mais aberta para inscrições.');
      }
      const f = acao.funcoes.find((x) => x.nome === funcao);
      if (!f) throw new ErroApi('Escolha uma função válida para esta ação.');

      const duplicada = db.inscricoes.find((i) => i.email === email && i.acao_id === acao.id && ATIVOS.includes(i.status));
      if (duplicada) {
        throw new ErroApi(`Este e-mail já tem uma inscrição ativa nesta ação (protocolo ${duplicada.protocolo}).`);
      }

      // Decisão automática: há vaga? confirma. Não há? lista de espera.
      const status = f.restantes > 0 ? STATUS.CONFIRMADA : STATUS.ESPERA;
      const agora = new Date().toISOString();
      const insc = {
        protocolo: gerarId('ES'),
        criado_em: agora,
        nome, email, telefone,
        acao_id: acao.id,
        acao_titulo: acao.titulo,
        acao_data: acao.data,
        funcao, observacoes, status,
        atualizado_em: agora,
        lembrete_enviado: ''
      };
      db.inscricoes.push(insc);

      const etapas = ['Inscrição gravada no banco de dados'];
      this.registrar(db, 'INSCRICAO', insc.protocolo, `${nome} se inscreveu em “${acao.titulo}” (${funcao}) → ${status}.`);
      let posicao = 0;
      if (status === STATUS.CONFIRMADA) {
        etapas.push(`Vaga verificada e reservada (${plural(f.restantes - 1, 'vaga restante', 'vagas restantes')} em ${funcao})`);
      } else {
        posicao = f.espera + 1;
        etapas.push(`Função lotada: inscrição colocada na lista de espera (posição ${posicao})`);
      }
      this.registrar(db, 'EMAIL', insc.protocolo,
        `E-mail de ${status === STATUS.CONFIRMADA ? 'confirmação' : 'lista de espera'} enviado para ${email} (simulado).`);
      etapas.push(`E-mail com o protocolo para ${email} (simulado no modo demonstração)`);
      this.registrar(db, 'EMAIL', insc.protocolo, `Coordenação notificada sobre a inscrição de ${nome} (simulado).`);
      etapas.push('Coordenação notificada da nova inscrição (simulado)');
      if (status === STATUS.CONFIRMADA && f.restantes - 1 === 0) {
        this.registrar(db, 'ALERTA', insc.protocolo, `A função ${funcao} em “${acao.titulo}” acabou de lotar.`);
        etapas.push('Função lotou: as próximas inscrições irão para a lista de espera');
      }
      this.salvar(db);
      return { inscricao: visaoPublica(insc, acao, posicao), etapas };
    },

    async consultar(protocolo, email) {
      await this.atraso();
      const db = this.ler();
      const insc = db.inscricoes.find((i) =>
        i.protocolo.toUpperCase() === String(protocolo).trim().toUpperCase() &&
        i.email === String(email).trim().toLowerCase());
      if (!insc) throw new ErroApi('Inscrição não encontrada. Confira o protocolo e o e-mail informados.');
      const acao = db.acoes.find((a) => a.id === insc.acao_id);
      return visaoPublica(insc, acao, this.posicaoEspera(db, insc));
    },

    /** WORKFLOW: voluntário avisa que não poderá ir → libera a vaga → promove a lista de espera. */
    async cancelar(protocolo, email) {
      await this.atraso(500);
      const db = this.ler();
      const insc = db.inscricoes.find((i) =>
        i.protocolo.toUpperCase() === String(protocolo).trim().toUpperCase() &&
        i.email === String(email).trim().toLowerCase());
      if (!insc) throw new ErroApi('Inscrição não encontrada.');
      if (![STATUS.CONFIRMADA, STATUS.ESPERA].includes(insc.status)) {
        throw new ErroApi('Esta inscrição não pode mais ser cancelada.');
      }
      const anterior = insc.status;
      insc.status = STATUS.CANCELADA;
      insc.atualizado_em = new Date().toISOString();
      this.registrar(db, 'CANCELAMENTO', insc.protocolo, `${insc.nome} avisou que não poderá comparecer a “${insc.acao_titulo}”.`);
      const promovida = anterior === STATUS.CONFIRMADA ? this.promoverListaDeEspera(db, insc.acao_id, insc.funcao) : null;
      this.salvar(db);
      const acao = db.acoes.find((a) => a.id === insc.acao_id);
      return { inscricao: visaoPublica(insc, acao), promovida: promovida ? { nome: promovida.nome, funcao: promovida.funcao } : null };
    },

    async painel() {
      await this.atraso();
      const db = this.ler();
      return {
        acoes: calcularOcupacao(db.acoes, db.inscricoes),
        inscricoes: [...db.inscricoes].sort((a, b) => b.criado_em.localeCompare(a.criado_em)),
        historico: db.historico
      };
    },

    /** WORKFLOW: coordenação muda o status (confirmar, presença, falta, cancelamento). */
    async atualizarStatus(protocolo, status) {
      await this.atraso(400);
      if (!Object.values(STATUS).includes(status)) throw new ErroApi('Status inválido.');
      const db = this.ler();
      const insc = db.inscricoes.find((i) => i.protocolo === protocolo);
      if (!insc) throw new ErroApi('Inscrição não encontrada.');
      const anterior = insc.status;
      if (anterior === status) return { inscricao: { ...insc }, promovida: null };

      if (OCUPAM_VAGA.includes(status) && !OCUPAM_VAGA.includes(anterior)) {
        const f = this.funcaoComOcupacao(db, insc.acao_id, insc.funcao);
        if (!f || f.restantes <= 0) {
          throw new ErroApi(`Não há vaga livre em ${insc.funcao}. Libere uma vaga antes de confirmar.`);
        }
      }
      insc.status = status;
      insc.atualizado_em = new Date().toISOString();
      this.registrar(db, 'STATUS', protocolo, `Status de ${insc.nome} alterado de “${anterior}” para “${status}”.`);
      if (status === STATUS.CONFIRMADA && anterior === STATUS.ESPERA) {
        this.registrar(db, 'EMAIL', protocolo, `E-mail “Sua vaga foi confirmada” enviado para ${insc.email} (simulado).`);
      }
      const liberouVaga = OCUPAM_VAGA.includes(anterior) && !OCUPAM_VAGA.includes(status);
      const promovida = liberouVaga ? this.promoverListaDeEspera(db, insc.acao_id, insc.funcao) : null;
      this.salvar(db);
      return { inscricao: { ...insc }, promovida };
    },

    async criarAcao(dados) {
      await this.atraso(400);
      const db = this.ler();
      const acao = validarNovaAcao(dados);
      acao.id = gerarId('AC');
      acao.status = 'Aberta';
      acao.criado_em = new Date().toISOString();
      db.acoes.push(acao);
      this.registrar(db, 'NOVA_ACAO', '', `Nova ação publicada: “${acao.titulo}” em ${fmtData(acao.data)} com ${plural(acao.funcoes.reduce((t, f) => t + f.vagas, 0), 'vaga', 'vagas')}.`);
      this.salvar(db);
      return { acao };
    },

    /** WORKFLOW AGENDADO: lembrete na véspera + alerta de vagas (no Apps Script roda todo dia às 8h). */
    async executarRotina() {
      await this.atraso(600);
      const db = this.ler();
      const amanha = somarDias(1);
      let lembretes = 0;
      db.inscricoes.forEach((i) => {
        if (i.status === STATUS.CONFIRMADA && i.acao_data === amanha && i.lembrete_enviado !== 'sim') {
          i.lembrete_enviado = 'sim';
          lembretes += 1;
          this.registrar(db, 'EMAIL', i.protocolo, `Lembrete da véspera enviado para ${i.email}: “${i.acao_titulo}” é amanhã (simulado).`);
        }
      });
      let alertas = 0;
      calcularOcupacao(db.acoes, db.inscricoes).forEach((a) => {
        const dias = diasAte(a.data);
        if (dias >= 0 && dias <= 3 && a.vagas && a.ocupadas / a.vagas < 0.5) {
          alertas += 1;
          this.registrar(db, 'ALERTA', '', `Alerta à coordenação: “${a.titulo}” acontece ${quandoTexto(dias)} e só tem ${a.ocupadas} de ${a.vagas} vagas preenchidas.`);
        }
      });
      this.registrar(db, 'ROTINA', '', `Rotina diária executada: ${plural(lembretes, 'lembrete enviado', 'lembretes enviados')}, ${plural(alertas, 'alerta', 'alertas')}.`);
      this.salvar(db);
      return { lembretes, alertas };
    }
  };

  /** Validação de uma nova ação (mesmas regras do Apps Script). */
  function validarNovaAcao(dados) {
    const acao = {
      titulo: limpar(dados.titulo, 80),
      data: limpar(dados.data, 10),
      inicio: limpar(dados.inicio, 5),
      fim: limpar(dados.fim, 5),
      local: limpar(dados.local, 120),
      descricao: limpar(dados.descricao, 300),
      funcoes: (dados.funcoes || [])
        .map((f) => ({ nome: limpar(f.nome, 50), vagas: Math.floor(Number(f.vagas)) }))
        .filter((f) => f.nome)
    };
    if (acao.titulo.length < 3) throw new ErroApi('Informe o título da ação.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(acao.data) || diasAte(acao.data) < 0) throw new ErroApi('Escolha uma data de hoje em diante.');
    if (!acao.inicio || !acao.fim || acao.fim <= acao.inicio) throw new ErroApi('O horário de término precisa ser depois do início.');
    if (acao.local.length < 3) throw new ErroApi('Informe o local da ação.');
    if (!acao.funcoes.length) throw new ErroApi('Cadastre pelo menos uma função.');
    if (acao.funcoes.some((f) => !(f.vagas >= 1 && f.vagas <= 200))) throw new ErroApi('Cada função precisa ter entre 1 e 200 vagas.');
    const nomes = acao.funcoes.map((f) => normalizar(f.nome));
    if (new Set(nomes).size !== nomes.length) throw new ErroApi('Há funções com o mesmo nome.');
    return acao;
  }

  /** Dados de exemplo do modo demonstração (datas relativas a hoje). */
  function dadosDeExemplo() {
    const agora = Date.now();
    const haDias = (d, h = 0) => new Date(agora - d * 86400000 - h * 3600000).toISOString();
    const sede = 'Sede do Coletivo · Rua das Acácias, 214, Jardim Esperança';

    const acoes = [
      { id: 'AC-SOPAO', titulo: 'Sopão solidário', data: somarDias(-6), inicio: '18:00', fim: '21:00', local: sede,
        descricao: 'Preparo e distribuição de sopa para pessoas em situação de rua no centro.',
        funcoes: [{ nome: 'Cozinha', vagas: 4 }, { nome: 'Distribuição', vagas: 4 }], status: 'Aberta', criado_em: haDias(24) },
      { id: 'AC-CESTAS', titulo: 'Distribuição de cestas básicas', data: somarDias(1), inicio: '08:00', fim: '12:00', local: sede,
        descricao: 'Recebimento, montagem e entrega de 120 cestas para as famílias cadastradas no bairro.',
        funcoes: [{ nome: 'Recepção e cadastro', vagas: 3 }, { nome: 'Montagem de cestas', vagas: 6 }, { nome: 'Entrega e carregamento', vagas: 4 }],
        status: 'Aberta', criado_em: haDias(14) },
      { id: 'AC-REFORCO', titulo: 'Reforço escolar de sábado', data: somarDias(4), inicio: '09:00', fim: '11:30', local: 'Escola Municipal Paulo Freire · sala 3',
        descricao: 'Apoio em leitura e matemática para crianças do 3º ao 5º ano.',
        funcoes: [{ nome: 'Tutoria de matemática', vagas: 3 }, { nome: 'Tutoria de leitura', vagas: 3 }, { nome: 'Apoio no lanche', vagas: 2 }],
        status: 'Aberta', criado_em: haDias(10) },
      { id: 'AC-PRACA', titulo: 'Mutirão de revitalização da praça', data: somarDias(9), inicio: '07:30', fim: '13:00', local: 'Praça da Comunidade · Jardim Esperança',
        descricao: 'Pintura de bancos e muros, plantio de mudas e limpeza geral da praça.',
        funcoes: [{ nome: 'Pintura', vagas: 8 }, { nome: 'Jardinagem', vagas: 5 }, { nome: 'Fotografia e registro', vagas: 1 }],
        status: 'Aberta', criado_em: haDias(7) },
      { id: 'AC-AGASALHO', titulo: 'Campanha do agasalho: triagem', data: somarDias(15), inicio: '14:00', fim: '18:00', local: 'Galpão da Associação de Moradores',
        descricao: 'Separação por tamanho, higienização e organização das roupas doadas.',
        funcoes: [{ nome: 'Triagem de roupas', vagas: 6 }, { nome: 'Organização do estoque', vagas: 3 }],
        status: 'Aberta', criado_em: haDias(3) },
      { id: 'AC-AULAS27', titulo: 'Volta às Aulas Solidária 2027', data: '2027-01-23', inicio: '08:30', fim: '12:30', local: 'Centro Comunitário São José · Rua do Campo, 80',
        descricao: 'Arrecadação, triagem de mochilas e montagem de kits de material escolar para crianças em vulnerabilidade.',
        funcoes: [{ nome: 'Triagem de materiais e livros', vagas: 6 }, { nome: 'Montagem e embalagem dos kits', vagas: 8 }, { nome: 'Acolhimento e entrega às famílias', vagas: 4 }],
        status: 'Aberta', criado_em: haDias(1) },
      { id: 'AC-PLANTIO27', titulo: 'Mutirão de Plantio Urbano 2027', data: '2027-02-27', inicio: '07:30', fim: '11:30', local: 'Parque Ecológico do Bairro · Setor Leste',
        descricao: 'Preparo do solo, plantio de mudas nativas e irrigação para revitalização da área verde comunitária.',
        funcoes: [{ nome: 'Preparo do solo e abertura de covas', vagas: 6 }, { nome: 'Plantio e tutoramento de mudas', vagas: 8 }, { nome: 'Apoio na irrigação e registro', vagas: 3 }],
        status: 'Aberta', criado_em: haDias(1) }
    ];

    const C = STATUS.CONFIRMADA;
    const E = STATUS.ESPERA;
    // [nome, ação, função, status, dias atrás]
    const pessoas = [
      ['Ana Paula Souza', 'AC-SOPAO', 'Cozinha', STATUS.PRESENTE, 18],
      ['Helena Castro', 'AC-SOPAO', 'Cozinha', STATUS.PRESENTE, 17],
      ['Roberto Dias', 'AC-SOPAO', 'Cozinha', STATUS.FALTOU, 16],
      ['Marcos Vinícius Lima', 'AC-SOPAO', 'Distribuição', STATUS.PRESENTE, 16],
      ['Juliana Ribeiro', 'AC-SOPAO', 'Distribuição', STATUS.PRESENTE, 15],
      ['Vanessa Lopes', 'AC-SOPAO', 'Distribuição', STATUS.PRESENTE, 14],
      ['Thiago Santos', 'AC-SOPAO', 'Distribuição', STATUS.FALTOU, 13],
      ['Ana Paula Souza', 'AC-CESTAS', 'Recepção e cadastro', C, 12],
      ['Marcos Vinícius Lima', 'AC-CESTAS', 'Recepção e cadastro', C, 11],
      ['Juliana Ribeiro', 'AC-CESTAS', 'Montagem de cestas', C, 11],
      ['Pedro Henrique Alves', 'AC-CESTAS', 'Montagem de cestas', C, 10],
      ['Fernanda Costa', 'AC-CESTAS', 'Montagem de cestas', C, 9],
      ['Rafael Moura', 'AC-CESTAS', 'Montagem de cestas', C, 8],
      ['Carlos Eduardo Nunes', 'AC-CESTAS', 'Entrega e carregamento', C, 8],
      ['Thiago Santos', 'AC-CESTAS', 'Entrega e carregamento', C, 7],
      ['Bruno Ferreira', 'AC-CESTAS', 'Entrega e carregamento', C, 6],
      ['Diego Rocha', 'AC-CESTAS', 'Entrega e carregamento', C, 5],
      ['Larissa Martins', 'AC-CESTAS', 'Entrega e carregamento', E, 4],
      ['Beatriz Oliveira', 'AC-REFORCO', 'Tutoria de matemática', C, 6],
      ['Lucas Gabriel Pereira', 'AC-REFORCO', 'Tutoria de matemática', C, 5],
      ['Camila Duarte', 'AC-REFORCO', 'Tutoria de leitura', C, 4],
      ['Lourdes Silva', 'AC-REFORCO', 'Apoio no lanche', C, 4],
      ['Eduardo Pires', 'AC-REFORCO', 'Apoio no lanche', STATUS.CANCELADA, 3],
      ['Gustavo Araújo', 'AC-PRACA', 'Pintura', C, 3],
      ['Patrícia Mendes', 'AC-PRACA', 'Pintura', C, 2],
      ['Renata Barbosa', 'AC-PRACA', 'Jardinagem', C, 2],
      ['Igor Cardoso', 'AC-PRACA', 'Fotografia e registro', C, 2],
      ['Mariana Teixeira', 'AC-PRACA', 'Fotografia e registro', E, 1],
      ['Sônia Ramos', 'AC-AGASALHO', 'Triagem de roupas', C, 0]
    ];

    const inscricoes = pessoas.map(([nome, acaoId, funcao, status, dias], i) => {
      const acao = acoes.find((a) => a.id === acaoId);
      const partes = normalizar(nome).replace(/[^a-z\s]/g, '').split(/\s+/);
      const criado = haDias(dias, (i * 5) % 11);
      return {
        protocolo: `ES-${(1679616 + i * 911777).toString(36).toUpperCase().slice(-7)}`,
        criado_em: criado,
        nome,
        email: `${partes[0]}.${partes[partes.length - 1]}@exemplo.org`,
        telefone: `(71) 9${8100 + ((i * 137) % 1800)}-${1000 + ((i * 271) % 8999)}`,
        acao_id: acao.id,
        acao_titulo: acao.titulo,
        acao_data: acao.data,
        funcao,
        observacoes: '',
        status,
        atualizado_em: criado,
        lembrete_enviado: ''
      };
    });

    const historico = [
      ...acoes.map((a) => ({ data_hora: a.criado_em, tipo: 'NOVA_ACAO', protocolo: '', descricao: `Nova ação publicada: “${a.titulo}”.` })),
      ...inscricoes.slice(-6).map((i) => ({
        data_hora: i.criado_em, tipo: 'INSCRICAO', protocolo: i.protocolo,
        descricao: `${i.nome} se inscreveu em “${i.acao_titulo}” (${i.funcao}) → ${i.status === STATUS.CANCELADA ? STATUS.CONFIRMADA : i.status}.`
      })),
      { data_hora: haDias(4), tipo: 'ALERTA', protocolo: '', descricao: 'A função Entrega e carregamento em “Distribuição de cestas básicas” acabou de lotar.' },
      { data_hora: haDias(3, -1), tipo: 'CANCELAMENTO', protocolo: inscricoes[22].protocolo, descricao: 'Eduardo Pires avisou que não poderá comparecer a “Reforço escolar de sábado”.' }
    ].sort((a, b) => b.data_hora.localeCompare(a.data_hora));

    return { acoes, inscricoes, historico };
  }

  const api = MODO_REMOTO ? ApiRemota : ApiLocal;

  /* ---------------------------------------------------------
     4. INTERFACE
     --------------------------------------------------------- */
  const estado = {
    acoes: [],
    painel: null,
    destacar: []
  };

  /* ----- Notificações (toasts) ----- */
  function toast(mensagem, tipo = 'sucesso', duracao = 4800) {
    const el = document.createElement('div');
    el.className = `toast is-${tipo}`;
    el.setAttribute('role', tipo === 'erro' ? 'alert' : 'status');
    el.innerHTML = `<p>${esc(mensagem)}</p>`;
    $('#toasts').append(el);
    setTimeout(() => {
      el.classList.add('is-saindo');
      el.addEventListener('animationend', () => el.remove(), { once: true });
    }, duracao);
  }

  /** Coloca/retira um botão do estado "carregando". */
  function ocupado(botao, ativo, texto = 'Aguarde…') {
    if (!botao) return;
    if (ativo) {
      botao.dataset.textoOriginal = botao.textContent;
      botao.textContent = texto;
      botao.classList.add('carregando');
      botao.disabled = true;
    } else {
      botao.textContent = botao.dataset.textoOriginal || botao.textContent;
      botao.classList.remove('carregando');
      botao.disabled = false;
    }
  }

  function animarNumero(el, valor) {
    const inicio = Number(el.dataset.valor || 0);
    const duracao = 900;
    const t0 = performance.now();
    el.dataset.valor = valor;
    const passo = (t) => {
      const p = Math.min(1, (t - t0) / duracao);
      const suave = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(inicio + (valor - inicio) * suave).toLocaleString('pt-BR');
      if (p < 1) requestAnimationFrame(passo);
    };
    requestAnimationFrame(passo);
  }

  /* ----- Modo de funcionamento (demonstração x Google Sheets) ----- */
  function aplicarModo() {
    const aviso = $('#aviso-modo');
    if (MODO_REMOTO) {
      aviso.hidden = true;
    } else {
      $('#aviso-texto').innerHTML = '<strong>Modo demonstração.</strong> Os dados ficam salvos neste navegador e os e-mails aparecem como simulados no histórico de automações.';
      $('#botao-restaurar').hidden = false;
    }
  }

  /* ----- Rotas ----- */
  const ROTAS = ['inicio', 'inscricao', 'acompanhar', 'coordenacao', 'sobre'];
  const TITULOS = {
    inicio: 'Escala Solidária · Inscrição e escala de voluntários',
    inscricao: 'Quero ser voluntário · Escala Solidária',
    acompanhar: 'Acompanhar minha inscrição · Escala Solidária',
    coordenacao: 'Painel da coordenação · Escala Solidária',
    sobre: 'Sobre o projeto · Escala Solidária'
  };
  let primeiraRota = true;

  function rotear() {
    const [trecho, parametro] = decodeURIComponent(location.hash.replace(/^#\/?/, '')).split('/');
    let rota = trecho || 'inicio';
    let alvo = null;
    if (!ROTAS.includes(rota)) {
      const el = document.getElementById(rota);
      const tela = el && el.closest('.tela');
      if (tela) {
        alvo = el;
        rota = tela.id.replace('tela-', '');
      } else {
        rota = 'inicio';
      }
    }

    $$('.tela').forEach((t) => { t.hidden = t.id !== `tela-${rota}`; });
    $$('[data-rota]').forEach((a) => {
      if (a.dataset.rota === rota) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    document.title = TITULOS[rota];
    fecharMenu();

    if (alvo) {
      requestAnimationFrame(() => alvo.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    } else {
      window.scrollTo({ top: 0, behavior: primeiraRota ? 'auto' : 'smooth' });
      if (!primeiraRota) $('#conteudo').focus({ preventScroll: true });
    }
    primeiraRota = false;

    if (rota === 'inicio') carregarAcoes({ silencioso: estado.acoes.length > 0 });
    if (rota === 'inscricao') prepararInscricao(parametro);
    if (rota === 'acompanhar') prepararConsulta();
    if (rota === 'coordenacao') carregarPainel();
  }

  function fecharMenu() {
    $('#menu-principal').classList.remove('is-aberto');
    $('#botao-menu').setAttribute('aria-expanded', 'false');
  }

  /* ----- Agenda de ações (tela inicial) ----- */
  const acoesAbertas = () => estado.acoes
    .filter((a) => a.status !== 'Encerrada' && diasAte(a.data) >= 0)
    .sort((a, b) => a.data.localeCompare(b.data) || a.inicio.localeCompare(b.inicio));

  async function carregarAcoes({ silencioso = false } = {}) {
    const lista = $('#lista-acoes');
    if (!silencioso) {
      lista.setAttribute('aria-busy', 'true');
      lista.innerHTML = '<div class="esqueleto"></div>'.repeat(3);
    }
    try {
      estado.acoes = await api.listarAcoes();
      renderAcoes();
      renderNumerosHero();
      preencherSelectAcoes();
      renderFuncoes();
    } catch (erro) {
      lista.innerHTML = `<p class="vazio">Não foi possível carregar as ações: ${esc(erro.message)}</p>`;
    } finally {
      lista.setAttribute('aria-busy', 'false');
    }
  }

  function renderNumerosHero() {
    const abertas = acoesAbertas();
    const valores = {
      acoes: abertas.length,
      confirmados: abertas.reduce((t, a) => t + a.ocupadas, 0),
      vagas: abertas.reduce((t, a) => t + a.restantes, 0)
    };
    $$('[data-numero]').forEach((el) => animarNumero(el, valores[el.dataset.numero] || 0));
  }

  function cartaoAcao(acao) {
    const dias = diasAte(acao.data);
    const lotada = acao.restantes === 0;
    const dia = fmtData(acao.data, { day: '2-digit' });
    const mes = fmtData(acao.data, { month: 'short' }).replace('.', '');
    const funcoes = acao.funcoes.map((f) => {
      const cheia = f.restantes === 0;
      return `
        <li>
          <p class="funcao-linha">
            <span>${esc(f.nome)}</span>
            <span class="funcao-vagas${cheia ? ' is-lotada' : ''}">${cheia ? 'Lotada' : `${f.ocupadas}/${f.vagas}`}</span>
          </p>
          <progress class="${cheia ? 'is-lotada' : ''}" max="${f.vagas}" value="${f.ocupadas}" aria-label="${esc(f.nome)}: ${f.ocupadas} de ${f.vagas} vagas preenchidas"></progress>
        </li>`;
    }).join('');

    return `
      <article class="cartao-acao" aria-labelledby="acao-${esc(acao.id)}">
        <header class="cartao-acao-topo">
          <time class="data-bloco" datetime="${esc(acao.data)}">
            <span class="data-dia">${dia}</span>
            <span class="data-mes">${esc(mes)}</span>
          </time>
          <hgroup>
            <p class="quando">${esc(quandoTexto(dias))} · ${esc(fmtData(acao.data, { weekday: 'long' }))}</p>
            <h3 id="acao-${esc(acao.id)}">${esc(acao.titulo)}</h3>
          </hgroup>
        </header>
        <dl class="meta">
          <div><dt>Horário</dt><dd><time>${esc(acao.inicio)}</time> às <time>${esc(acao.fim)}</time></dd></div>
          <div><dt>Local</dt><dd>${esc(acao.local)}</dd></div>
        </dl>
        ${acao.descricao ? `<p class="cartao-acao-desc">${esc(acao.descricao)}</p>` : ''}
        <ul class="funcoes" aria-label="Vagas por função">${funcoes}</ul>
        <footer class="cartao-acao-rodape">
          <p class="restantes${lotada ? ' is-lotada' : ''}">
            ${lotada ? 'Vagas preenchidas · entre na lista de espera' : plural(acao.restantes, 'vaga aberta', 'vagas abertas')}
          </p>
          <a class="botao botao-primario" href="#inscricao/${encodeURIComponent(acao.id)}">Quero participar</a>
        </footer>
      </article>`;
  }

  function renderAcoes() {
    const abertas = acoesAbertas();
    $('#lista-acoes').innerHTML = abertas.length
      ? abertas.map(cartaoAcao).join('')
      : '<p class="vazio">Nenhuma ação aberta no momento. Volte em breve!</p>';
  }

  /* ----- Inscrição ----- */
  function preencherSelectAcoes() {
    const select = $('#insc-acao');
    const atual = select.value;
    select.innerHTML = '<option value="">Selecione uma ação</option>' + acoesAbertas().map((a) => {
      const vagas = a.restantes > 0 ? plural(a.restantes, 'vaga', 'vagas') : 'lista de espera';
      return `<option value="${esc(a.id)}">${esc(fmtData(a.data))} · ${esc(a.titulo)} (${vagas})</option>`;
    }).join('');
    if (atual && [...select.options].some((o) => o.value === atual)) select.value = atual;
  }

  function renderFuncoes() {
    const container = $('#lista-funcoes');
    const acao = estado.acoes.find((a) => a.id === $('#insc-acao').value);
    const marcada = (container.querySelector('input:checked') || {}).value;
    if (!acao) {
      container.innerHTML = '<p class="vazio">Selecione uma ação para ver as funções e as vagas.</p>';
      return;
    }
    container.innerHTML = acao.funcoes.map((f) => {
      const cheia = f.restantes === 0;
      const detalhe = cheia
        ? `Lotada · lista de espera${f.espera ? ` (${f.espera} na fila)` : ''}`
        : `${f.restantes} de ${plural(f.vagas, 'vaga livre', 'vagas livres')}`;
      return `
        <label class="opcao-funcao${cheia ? ' is-lotada' : ''}">
          <input type="radio" name="funcao" value="${esc(f.nome)}"${f.nome === marcada ? ' checked' : ''}>
          <span class="opcao-corpo">
            <strong>${esc(f.nome)}</strong>
            <small>${esc(detalhe)}</small>
          </span>
        </label>`;
    }).join('');
  }

  function prepararInscricao(acaoId) {
    $('#resultado-inscricao').hidden = true;
    $('#inscricao-layout').hidden = false;
    const aplicar = () => {
      preencherSelectAcoes();
      if (acaoId && acoesAbertas().some((a) => a.id === acaoId)) $('#insc-acao').value = acaoId;
      renderFuncoes();
    };
    if (estado.acoes.length) aplicar();
    carregarAcoes({ silencioso: true }).then(aplicar);
  }

  const CAMPOS_INSCRICAO = {
    nome: { campo: '#insc-nome', erro: '#erro-insc-nome' },
    email: { campo: '#insc-email', erro: '#erro-insc-email' },
    telefone: { campo: '#insc-telefone', erro: '#erro-insc-telefone' },
    acao: { campo: '#insc-acao', erro: '#erro-insc-acao' },
    funcao: { campo: '.grupo-funcoes', erro: '#erro-insc-funcao' },
    consentimento: { campo: '#insc-consentimento', erro: '#erro-insc-consentimento' }
  };

  function definirErro(chave, mensagem) {
    const { campo, erro } = CAMPOS_INSCRICAO[chave];
    const el = $(campo);
    $(erro).textContent = mensagem || '';
    if (mensagem) el.setAttribute('aria-invalid', 'true');
    else el.removeAttribute('aria-invalid');
  }

  function validarFormInscricao(form) {
    const dados = {
      nome: form.nome.value.trim(),
      email: form.email.value.trim(),
      telefone: form.telefone.value.trim(),
      acao_id: form.acao_id.value,
      funcao: (form.querySelector('input[name="funcao"]:checked') || {}).value || '',
      observacoes: form.observacoes.value.trim(),
      consentimento: form.consentimento.checked,
      site: form.site.value // campo-armadilha antispam (deve ficar vazio)
    };
    const digitos = dados.telefone.replace(/\D/g, '');
    const erros = {
      nome: dados.nome.length < 3 || !dados.nome.includes(' ') ? 'Informe seu nome e sobrenome.' : '',
      email: !EMAIL_RE.test(dados.email) ? 'Informe um e-mail válido, ex.: nome@email.com.' : '',
      telefone: digitos.length < 10 || digitos.length > 13 ? 'Informe um WhatsApp com DDD.' : '',
      acao: !dados.acao_id ? 'Escolha uma ação.' : '',
      funcao: dados.acao_id && !dados.funcao ? 'Escolha a função em que você quer ajudar.' : '',
      consentimento: !dados.consentimento ? 'Para continuar, autorize o uso dos dados.' : ''
    };
    Object.entries(erros).forEach(([chave, msg]) => definirErro(chave, msg));
    const primeiro = Object.keys(erros).find((k) => erros[k]);
    if (primeiro) {
      const el = $(CAMPOS_INSCRICAO[primeiro].campo);
      (el.matches('fieldset') ? el.querySelector('input') || el : el).focus();
      return null;
    }
    return dados;
  }

  /** Máscara simples de telefone: (71) 99999-9999 */
  function mascararTelefone(ev) {
    const d = ev.target.value.replace(/\D/g, '').slice(0, 11);
    let v = d;
    if (d.length > 2) v = `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length > 7) v = `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
    ev.target.value = v;
  }

  async function enviarInscricao(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    const dados = validarFormInscricao(form);
    if (!dados) return;
    const botao = $('#botao-inscrever');
    ocupado(botao, true, 'Enviando inscrição…');
    try {
      const resposta = await api.inscrever(dados);
      sessionStorage.setItem('escala-ultima', JSON.stringify({ protocolo: resposta.inscricao.protocolo, email: dados.email }));
      mostrarResultadoInscricao(resposta);
      form.reset();
      carregarAcoes({ silencioso: true });
    } catch (erro) {
      toast(erro.message, 'erro', 6500);
    } finally {
      ocupado(botao, false);
    }
  }

  function mostrarResultadoInscricao({ inscricao, etapas }) {
    const confirmada = inscricao.status === STATUS.CONFIRMADA;
    const caixa = $('#resultado-inscricao');
    caixa.innerHTML = `
      <p class="resultado-selo${confirmada ? '' : ' is-espera'}">${confirmada ? 'Vaga garantida' : 'Função lotada'}</p>
      <h2>${confirmada ? 'Inscrição confirmada' : 'Você está na lista de espera'}</h2>
      <p>${confirmada
        ? `Obrigado, ${esc(primeiroNome(inscricao.nome))}! Sua vaga está garantida. Você vai receber um lembrete na véspera.`
        : `Obrigado, ${esc(primeiroNome(inscricao.nome))}! A função escolhida está lotada. Você é o nº ${inscricao.posicao_espera} da fila e será avisado por e-mail se uma vaga abrir.`}</p>
      <dl class="resumo">
        <div><dt>Protocolo</dt><dd><strong class="protocolo">${esc(inscricao.protocolo)}</strong><button type="button" class="botao-copiar" data-copiar="${esc(inscricao.protocolo)}">Copiar</button></dd></div>
        <div><dt>Status</dt><dd><span class="${classeStatus(inscricao.status)}">${esc(inscricao.status)}</span></dd></div>
        <div><dt>Ação</dt><dd>${esc(inscricao.acao_titulo)}</dd></div>
        <div><dt>Quando</dt><dd>${esc(fmtDataLonga(inscricao.acao_data))}${inscricao.inicio ? `, ${esc(inscricao.inicio)}` : ''}</dd></div>
        <div><dt>Função</dt><dd>${esc(inscricao.funcao)}</dd></div>
        <div><dt>Local</dt><dd>${esc(inscricao.local || '—')}</dd></div>
      </dl>
      <h3 class="etapas-titulo">Workflow executado automaticamente</h3>
      <ol class="etapas">${(etapas || []).map((e) => `<li>${esc(e)}</li>`).join('')}</ol>
      ${MODO_REMOTO ? '' : '<p class="nota-demo">Modo demonstração: nenhum e-mail real é enviado. Guarde o protocolo acima para acompanhar sua inscrição.</p>'}
      <p class="grupo-botoes">
        <a class="botao botao-fantasma" href="#acompanhar">Acompanhar inscrição</a>
        <button type="button" class="botao botao-primario" data-nova-inscricao>Fazer outra inscrição</button>
      </p>`;
    $('#inscricao-layout').hidden = true;
    caixa.hidden = false;
    caixa.focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ----- Consulta pelo voluntário ----- */
  function prepararConsulta() {
    try {
      const ultima = JSON.parse(sessionStorage.getItem('escala-ultima') || 'null');
      if (ultima && !$('#consulta-protocolo').value) {
        $('#consulta-protocolo').value = ultima.protocolo;
        $('#consulta-email').value = ultima.email;
      }
    } catch (e) { /* ignora */ }
  }

  async function consultarInscricao(ev) {
    ev.preventDefault();
    const protocolo = $('#consulta-protocolo').value.trim().toUpperCase();
    const email = $('#consulta-email').value.trim();
    if (!protocolo || !EMAIL_RE.test(email)) {
      toast('Informe o protocolo e o e-mail usados na inscrição.', 'erro');
      return;
    }
    const botao = $('#botao-consultar');
    ocupado(botao, true, 'Consultando…');
    try {
      renderConsulta(await api.consultar(protocolo, email), email);
    } catch (erro) {
      $('#resultado-consulta').innerHTML = `<p class="vazio">${esc(erro.message)}</p>`;
    } finally {
      ocupado(botao, false);
    }
  }

  function renderConsulta(i, email) {
    const s = i.status;
    const passoVaga = OCUPAM_VAGA.includes(s) ? 'is-feita' : s === STATUS.ESPERA ? 'is-atual' : s === STATUS.CANCELADA ? 'is-erro' : '';
    const passoFinal = s === STATUS.PRESENTE ? 'is-feita' : s === STATUS.FALTOU || s === STATUS.CANCELADA ? 'is-erro' : '';
    const textoVaga = s === STATUS.ESPERA ? `Na lista de espera (nº ${i.posicao_espera})` : s === STATUS.CANCELADA ? 'Inscrição cancelada' : 'Vaga confirmada';
    const textoFinal = s === STATUS.PRESENTE ? 'Presença registrada. Obrigado!' : s === STATUS.FALTOU ? 'Falta registrada' : s === STATUS.CANCELADA ? 'Não participará' : 'Participação no dia da ação';
    const podeCancelar = [STATUS.CONFIRMADA, STATUS.ESPERA].includes(s) && diasAte(i.acao_data) >= 0;

    $('#resultado-consulta').innerHTML = `
      <article class="cartao consulta" aria-labelledby="consulta-titulo">
        <header class="consulta-topo">
          <h2 id="consulta-titulo">${esc(i.acao_titulo)}</h2>
          <span class="${classeStatus(s)}">${esc(s)}</span>
        </header>
        <ol class="linha-tempo" aria-label="Andamento da inscrição">
          <li class="is-feita">Inscrição recebida</li>
          <li class="${passoVaga}">${esc(textoVaga)}</li>
          <li class="${passoFinal}">${esc(textoFinal)}</li>
        </ol>
        <dl class="resumo">
          <div><dt>Protocolo</dt><dd class="protocolo">${esc(i.protocolo)}</dd></div>
          <div><dt>Voluntário</dt><dd>${esc(i.nome)}</dd></div>
          <div><dt>Quando</dt><dd>${esc(fmtDataLonga(i.acao_data))}${i.inicio ? `, ${esc(i.inicio)} às ${esc(i.fim)}` : ''}</dd></div>
          <div><dt>Função</dt><dd>${esc(i.funcao)}</dd></div>
          <div><dt>Local</dt><dd>${esc(i.local || '—')}</dd></div>
          <div><dt>Faltam</dt><dd>${diasAte(i.acao_data) >= 0 ? esc(quandoTexto(diasAte(i.acao_data))) : 'Ação realizada'}</dd></div>
        </dl>
        ${podeCancelar ? `
          <p class="grupo-botoes">
            <button type="button" class="botao botao-perigo" data-cancelar="${esc(i.protocolo)}" data-email="${esc(email)}">Não vou poder ir: liberar minha vaga</button>
          </p>` : ''}
      </article>`;
  }

  async function cancelarPeloVoluntario(botao) {
    const ok = window.confirm('Confirmar o cancelamento? Sua vaga será repassada automaticamente para a próxima pessoa da lista de espera.');
    if (!ok) return;
    ocupado(botao, true, 'Cancelando…');
    try {
      const r = await api.cancelar(botao.dataset.cancelar, botao.dataset.email);
      renderConsulta(r.inscricao, botao.dataset.email);
      toast('Inscrição cancelada. Obrigado por avisar!');
      if (r.promovida) toast(`Workflow: ${primeiroNome(r.promovida.nome)} saiu da lista de espera e ficou com a vaga.`, 'info', 6500);
      carregarAcoes({ silencioso: true });
    } catch (erro) {
      toast(erro.message, 'erro');
      ocupado(botao, false);
    }
  }

  /* ----- Painel da coordenação ----- */
  let pedidoPainel = 0; // descarta respostas antigas quando há dois pedidos seguidos
  async function carregarPainel({ silencioso = false } = {}) {
    const painel = $('#painel-conteudo');
    if (MODO_REMOTO && !ApiRemota.chave()) {
      // Sem senha ainda: mostra o login sem consultar o servidor.
      painel.hidden = true;
      $('#cabecalho-painel').hidden = true;
      $('#form-chave').hidden = false;
      return;
    }
    const meu = ++pedidoPainel;
    if (!silencioso) painel.setAttribute('aria-busy', 'true');
    try {
      const dados = await api.painel();
      if (meu !== pedidoPainel) return;
      estado.painel = dados;
      $('#form-chave').hidden = true;
      $('#cabecalho-painel').hidden = false;
      painel.hidden = false;
      renderPainel();
    } catch (erro) {
      if (meu !== pedidoPainel) return;
      if (erro.codigo === 'CHAVE_INVALIDA') {
        sessionStorage.removeItem('escala-chave');
        painel.hidden = true;
        $('#cabecalho-painel').hidden = true;
        $('#form-chave').hidden = false;
        toast('Senha da coordenação incorreta.', 'erro');
        $('#chave-coordenacao').focus();
      } else {
        toast(`Não foi possível carregar o painel: ${erro.message}`, 'erro', 7000);
      }
    } finally {
      painel.setAttribute('aria-busy', 'false');
    }
  }

  function renderPainel() {
    renderIndicadores();
    renderAlertas();
    preencherFiltros();
    renderTabela();
    preencherSelectEscala();
    renderEscala();
    renderHistorico();
  }

  function renderIndicadores() {
    const { acoes, inscricoes } = estado.painel;
    const futuras = acoes.filter((a) => diasAte(a.data) >= 0);
    const idsFuturas = new Set(futuras.map((a) => a.id));
    const vagas = futuras.reduce((t, a) => t + a.vagas, 0);
    const ocupadas = futuras.reduce((t, a) => t + a.ocupadas, 0);
    const espera = inscricoes.filter((i) => i.status === STATUS.ESPERA && idsFuturas.has(i.acao_id)).length;
    const presentes = inscricoes.filter((i) => i.status === STATUS.PRESENTE).length;
    const faltas = inscricoes.filter((i) => i.status === STATUS.FALTOU).length;
    const taxa = presentes + faltas ? Math.round((presentes / (presentes + faltas)) * 100) : null;
    const pct = vagas ? Math.round((ocupadas / vagas) * 100) : 0;

    const itens = [
      { rotulo: 'Voluntários confirmados', valor: ocupadas, detalhe: `em ${plural(futuras.length, 'ação futura', 'ações futuras')}` },
      { rotulo: 'Vagas preenchidas', valor: `${pct}%`, detalhe: `${ocupadas} de ${vagas} vagas` },
      { rotulo: 'Na lista de espera', valor: espera, detalhe: 'aguardando uma vaga abrir' },
      { rotulo: 'Taxa de presença', valor: taxa === null ? '—' : `${taxa}%`, detalhe: `${plural(presentes, 'presença', 'presenças')} · ${plural(faltas, 'falta', 'faltas')}` }
    ];
    $('#indicadores').innerHTML = itens.map((it) => `
      <li class="indicador">
        <p class="indicador-rotulo">${esc(it.rotulo)}</p>
        <p class="indicador-valor">${esc(it.valor)}</p>
        <p class="indicador-detalhe">${esc(it.detalhe)}</p>
      </li>`).join('');
  }

  function renderAlertas() {
    const { acoes, inscricoes } = estado.painel;
    const alertas = [];
    acoes.forEach((a) => {
      const dias = diasAte(a.data);
      if (dias < 0) {
        const pendentes = inscricoes.filter((i) => i.acao_id === a.id && i.status === STATUS.CONFIRMADA).length;
        if (pendentes) {
          alertas.push({ tipo: '', texto: `Registre a presença de ${plural(pendentes, 'voluntário', 'voluntários')} em <strong>${esc(a.titulo)}</strong> (realizada ${esc(quandoTexto(dias))}).` });
        }
        return;
      }
      if (dias <= 10 && a.vagas && a.ocupadas / a.vagas < 0.6) {
        alertas.push({ tipo: '', texto: `<strong>${esc(a.titulo)}</strong> acontece ${esc(quandoTexto(dias))} e tem ${a.ocupadas} de ${a.vagas} vagas preenchidas. Faltam ${plural(a.restantes, 'voluntário', 'voluntários')}.` });
      }
      a.funcoes.forEach((f) => {
        if (f.restantes === 0 && f.espera > 0) {
          alertas.push({ tipo: 'is-espera', texto: `<strong>${esc(f.nome)}</strong> em ${esc(a.titulo)} está lotada com ${plural(f.espera, 'pessoa', 'pessoas')} na lista de espera. Considere abrir mais vagas.` });
        }
      });
    });
    if (!alertas.length) alertas.push({ tipo: 'is-ok', texto: 'Tudo certo! Nenhuma ação precisa de atenção agora.' });
    $('#lista-alertas').innerHTML = alertas.map((a) => `<li class="${a.tipo}">${a.texto}</li>`).join('');
  }

  function preencherFiltros() {
    const selAcao = $('#filtro-acao');
    const atual = selAcao.value;
    const acoes = [...estado.painel.acoes].sort((a, b) => a.data.localeCompare(b.data));
    selAcao.innerHTML = '<option value="">Todas</option>' + acoes.map((a) =>
      `<option value="${esc(a.id)}">${esc(fmtData(a.data))} · ${esc(a.titulo)}</option>`).join('');
    if ([...selAcao.options].some((o) => o.value === atual)) selAcao.value = atual;

    const selStatus = $('#filtro-status');
    if (selStatus.options.length <= 1) {
      selStatus.insertAdjacentHTML('beforeend', Object.values(STATUS).map((s) => `<option>${esc(s)}</option>`).join(''));
    }
  }

  function inscricoesFiltradas() {
    if (!estado.painel) return [];
    const busca = normalizar($('#filtro-busca').value.trim());
    const acao = $('#filtro-acao').value;
    const status = $('#filtro-status').value;
    return estado.painel.inscricoes.filter((i) =>
      (!acao || i.acao_id === acao) &&
      (!status || i.status === status) &&
      (!busca || normalizar(`${i.nome} ${i.email} ${i.protocolo} ${i.funcao}`).includes(busca)));
  }

  function renderTabela() {
    const linhas = inscricoesFiltradas();
    const total = estado.painel.inscricoes.length;
    $('#contagem-inscricoes').textContent = linhas.length === total
      ? plural(total, 'inscrição', 'inscrições')
      : `${linhas.length} de ${plural(total, 'inscrição', 'inscrições')}`;

    if (!linhas.length) {
      $('#corpo-inscricoes').innerHTML = '<tr><td colspan="6" class="vazio-celula">Nenhuma inscrição encontrada com esses filtros.</td></tr>';
      return;
    }
    const opcoes = Object.values(STATUS);
    $('#corpo-inscricoes').innerHTML = linhas.map((i) => `
      <tr class="${estado.destacar.includes(i.protocolo) ? 'is-destaque' : ''}">
        <td><code>${esc(i.protocolo)}</code><small>${esc(fmtDataHora(i.criado_em))}</small></td>
        <td><strong>${esc(i.nome)}</strong><a href="mailto:${esc(i.email)}">${esc(i.email)}</a><small>${esc(i.telefone)}</small></td>
        <td>${esc(i.acao_titulo)}<small>${esc(i.funcao)}</small></td>
        <td><time datetime="${esc(i.acao_data)}">${esc(fmtData(i.acao_data))}</time><small>${esc(quandoTexto(diasAte(i.acao_data)))}</small></td>
        <td><span class="${classeStatus(i.status)}">${esc(i.status)}</span></td>
        <td>
          <label class="visualmente-oculto" for="status-${esc(i.protocolo)}">Alterar status de ${esc(i.nome)}</label>
          <select id="status-${esc(i.protocolo)}" data-protocolo="${esc(i.protocolo)}" data-atual="${esc(i.status)}">
            ${opcoes.map((s) => `<option${s === i.status ? ' selected' : ''}>${esc(s)}</option>`).join('')}
          </select>
        </td>
      </tr>`).join('');
    estado.destacar = [];
  }

  async function alterarStatus(select) {
    const protocolo = select.dataset.protocolo;
    const novo = select.value;
    select.disabled = true;
    try {
      const r = await api.atualizarStatus(protocolo, novo);
      toast(`Status de ${primeiroNome(r.inscricao.nome)} atualizado para “${novo}”.`);
      if (r.promovida) {
        toast(`Workflow: ${r.promovida.nome} saiu da lista de espera, foi confirmado(a) em ${r.promovida.funcao} e avisado(a) por e-mail.`, 'info', 7500);
      }
      estado.destacar = [protocolo, r.promovida && r.promovida.protocolo].filter(Boolean);
      await carregarPainel({ silencioso: true });
      carregarAcoes({ silencioso: true });
    } catch (erro) {
      select.value = select.dataset.atual;
      toast(erro.message, 'erro', 6500);
    } finally {
      select.disabled = false;
    }
  }

  function exportarCsv() {
    const linhas = inscricoesFiltradas();
    if (!linhas.length) {
      toast('Nenhuma inscrição para exportar com os filtros atuais.', 'info');
      return;
    }
    const cabecalho = ['Protocolo', 'Data da inscrição', 'Nome', 'E-mail', 'WhatsApp', 'Ação', 'Data da ação', 'Função', 'Status', 'Observações'];
    const csv = [cabecalho, ...linhas.map((i) => [
      i.protocolo, fmtDataHora(i.criado_em), i.nome, i.email, i.telefone,
      i.acao_titulo, fmtData(i.acao_data), i.funcao, i.status, i.observacoes || ''
    ])].map((linha) => linha.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');

    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `inscricoes-voluntarios-${hoje()}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    toast(`${plural(linhas.length, 'inscrição exportada', 'inscrições exportadas')} para CSV.`);
  }

  function preencherSelectEscala() {
    const select = $('#escala-acao');
    const atual = select.value;
    const acoes = [...estado.painel.acoes].sort((a, b) => a.data.localeCompare(b.data));
    select.innerHTML = acoes.map((a) =>
      `<option value="${esc(a.id)}">${esc(fmtData(a.data))} · ${esc(a.titulo)}${diasAte(a.data) < 0 ? ' (realizada)' : ''}</option>`
    ).join('');
    const proxima = acoes.find((a) => diasAte(a.data) >= 0);
    select.value = atual && acoes.some((a) => a.id === atual) ? atual : ((proxima || acoes[0] || {}).id || '');
  }

  function renderEscala() {
    const acao = estado.painel.acoes.find((a) => a.id === $('#escala-acao').value);
    if (!acao) {
      $('#escala').innerHTML = '<p class="vazio">Nenhuma ação cadastrada.</p>';
      return;
    }
    const inscritos = estado.painel.inscricoes.filter((i) => i.acao_id === acao.id);
    const porData = (a, b) => a.criado_em.localeCompare(b.criado_em);
    const blocos = acao.funcoes.map((f) => {
      const confirmados = inscritos.filter((i) => i.funcao === f.nome && OCUPAM_VAGA.includes(i.status)).sort(porData);
      const fila = inscritos.filter((i) => i.funcao === f.nome && i.status === STATUS.ESPERA).sort(porData);
      const item = (i) => `<li>${esc(i.nome)} <small>· ${esc(i.telefone)}${i.status !== STATUS.CONFIRMADA ? ` · ${esc(i.status)}` : ''}</small></li>`;
      return `
        <section class="escala-funcao" aria-label="${esc(f.nome)}">
          <h3>${esc(f.nome)} <span>${f.ocupadas}/${f.vagas}</span></h3>
          ${confirmados.length ? `<ol>${confirmados.map(item).join('')}</ol>` : '<p class="escala-vazia">Nenhum voluntário confirmado ainda.</p>'}
          ${fila.length ? `<p class="escala-espera">Lista de espera</p><ol>${fila.map(item).join('')}</ol>` : ''}
        </section>`;
    }).join('');
    $('#escala').innerHTML = `
      <p class="escala-meta"><strong>${esc(acao.titulo)}</strong> · ${esc(fmtDataLonga(acao.data))}, ${esc(acao.inicio)} às ${esc(acao.fim)} · ${esc(acao.local)}</p>
      <div class="escala-grade">${blocos}</div>`;
  }

  const TIPOS_HISTORICO = {
    INSCRICAO: { classe: 'tipo-inscricao', rotulo: 'Nova inscrição' },
    EMAIL: { classe: 'tipo-email', rotulo: 'Notificação' },
    ALERTA: { classe: 'tipo-alerta', rotulo: 'Alerta' },
    PROMOCAO: { classe: 'tipo-promocao', rotulo: 'Lista de espera' },
    STATUS: { classe: 'tipo-status', rotulo: 'Status' },
    NOVA_ACAO: { classe: 'tipo-acao', rotulo: 'Nova ação' },
    CANCELAMENTO: { classe: 'tipo-promocao', rotulo: 'Cancelamento' },
    ROTINA: { classe: 'tipo-alerta', rotulo: 'Rotina diária' }
  };

  function renderHistorico() {
    const itens = (estado.painel.historico || []).slice(0, 40);
    $('#historico').innerHTML = itens.length ? itens.map((h) => {
      const t = TIPOS_HISTORICO[h.tipo] || TIPOS_HISTORICO.STATUS;
      return `
        <li class="${t.classe}">
          <p class="historico-tipo">${esc(t.rotulo)} · <time datetime="${esc(h.data_hora)}">${esc(fmtDataHora(h.data_hora))}</time></p>
          <p>${esc(h.descricao)}</p>
        </li>`;
    }).join('') : '<li><p class="escala-vazia">Nenhuma automação registrada ainda.</p></li>';
  }

  async function executarRotina(botao) {
    ocupado(botao, true, 'Executando…');
    try {
      const r = await api.executarRotina();
      const renovadas = r.criadas ? ` ${plural(r.criadas, 'nova edição agendada', 'novas edições agendadas')}.` : '';
      toast(`Rotina executada: ${plural(r.lembretes, 'lembrete enviado', 'lembretes enviados')} para a ação de amanhã e ${plural(r.alertas, 'alerta', 'alertas')} à coordenação.${renovadas}`, 'sucesso', 6500);
      await carregarPainel({ silencioso: true });
    } catch (erro) {
      toast(erro.message, 'erro');
    } finally {
      ocupado(botao, false);
    }
  }

  /* ----- Diálogo: nova ação ----- */
  function adicionarLinhaFuncao() {
    $('#linhas-funcoes').append($('#modelo-funcao').content.cloneNode(true));
  }

  function abrirDialogoAcao() {
    const form = $('#form-acao');
    form.reset();
    $('#linhas-funcoes').innerHTML = '';
    adicionarLinhaFuncao();
    adicionarLinhaFuncao();
    $('#acao-data').min = hoje();
    $('#acao-data').value = somarDias(7);
    $('#erro-form-acao').textContent = '';
    $('#dialogo-acao').showModal();
    $('#acao-titulo').focus();
  }

  async function salvarAcao(ev) {
    ev.preventDefault();
    const form = ev.currentTarget;
    const dados = {
      titulo: form.titulo.value,
      data: form.data.value,
      inicio: form.inicio.value,
      fim: form.fim.value,
      local: form.local.value,
      descricao: form.descricao.value,
      funcoes: $$('.linha-funcao', form).map((linha) => ({
        nome: $('[name="funcao_nome"]', linha).value,
        vagas: $('[name="funcao_vagas"]', linha).value
      }))
    };
    try {
      validarNovaAcao(dados);
    } catch (erro) {
      $('#erro-form-acao').textContent = erro.message;
      return;
    }
    const botao = $('#botao-salvar-acao');
    ocupado(botao, true, 'Publicando…');
    try {
      const r = await api.criarAcao(dados);
      $('#dialogo-acao').close();
      toast(`Ação “${r.acao.titulo}” publicada. Ela já aparece na agenda pública.`);
      await carregarPainel({ silencioso: true });
      carregarAcoes({ silencioso: true });
    } catch (erro) {
      $('#erro-form-acao').textContent = erro.message;
    } finally {
      ocupado(botao, false);
    }
  }

  /* ----- Ligações de eventos ----- */
  function ligarEventos() {
    window.addEventListener('hashchange', rotear);

    $('#botao-menu').addEventListener('click', () => {
      const aberto = $('#menu-principal').classList.toggle('is-aberto');
      $('#botao-menu').setAttribute('aria-expanded', String(aberto));
    });

    // Inscrição
    const formInscricao = $('#form-inscricao');
    formInscricao.addEventListener('submit', enviarInscricao);
    $('#insc-acao').addEventListener('change', () => { renderFuncoes(); definirErro('acao', ''); });
    $('#insc-telefone').addEventListener('input', mascararTelefone);
    formInscricao.addEventListener('input', (ev) => {
      const mapa = { nome: 'nome', email: 'email', telefone: 'telefone', consentimento: 'consentimento', funcao: 'funcao' };
      if (mapa[ev.target.name]) definirErro(mapa[ev.target.name], '');
    });
    formInscricao.addEventListener('change', (ev) => {
      if (ev.target.name === 'funcao' || ev.target.name === 'consentimento') definirErro(ev.target.name, '');
    });

    $('#resultado-inscricao').addEventListener('click', async (ev) => {
      const copiar = ev.target.closest('[data-copiar]');
      if (copiar) {
        try {
          await navigator.clipboard.writeText(copiar.dataset.copiar);
          copiar.textContent = 'Copiado!';
        } catch (e) {
          toast('Não foi possível copiar. Anote o protocolo.', 'erro');
        }
      }
      if (ev.target.closest('[data-nova-inscricao]')) {
        prepararInscricao();
        $('#insc-nome').focus();
      }
    });

    // Consulta
    $('#form-consulta').addEventListener('submit', consultarInscricao);
    $('#resultado-consulta').addEventListener('click', (ev) => {
      const botao = ev.target.closest('[data-cancelar]');
      if (botao) cancelarPeloVoluntario(botao);
    });

    // Painel
    const botaoVerSenha = $('#botao-ver-senha');
    const inputSenha = $('#chave-coordenacao');
    if (botaoVerSenha && inputSenha) {
      botaoVerSenha.addEventListener('click', () => {
        const visivel = inputSenha.type === 'text';
        inputSenha.type = visivel ? 'password' : 'text';
        botaoVerSenha.setAttribute('aria-pressed', String(!visivel));
        botaoVerSenha.setAttribute('aria-label', visivel ? 'Mostrar senha' : 'Ocultar senha');
        const aberto = botaoVerSenha.querySelector('.icone-olho-aberto');
        const fechado = botaoVerSenha.querySelector('.icone-olho-fechado');
        if (aberto && fechado) {
          aberto.hidden = !visivel;
          fechado.hidden = visivel;
        }
      });
    }

    $('#form-chave').addEventListener('submit', (ev) => {
      ev.preventDefault();
      sessionStorage.setItem('escala-chave', $('#chave-coordenacao').value.trim());
      carregarPainel();
    });
    $('#form-filtros').addEventListener('input', () => estado.painel && renderTabela());
    $('#form-filtros').addEventListener('change', () => estado.painel && renderTabela());
    $('#form-filtros').addEventListener('reset', () => setTimeout(() => estado.painel && renderTabela()));
    $('#form-filtros').addEventListener('submit', (ev) => ev.preventDefault());
    $('#corpo-inscricoes').addEventListener('change', (ev) => {
      const select = ev.target.closest('select[data-protocolo]');
      if (select) alterarStatus(select);
    });
    $('#escala-acao').addEventListener('change', renderEscala);
    $('#botao-imprimir').addEventListener('click', () => {
      document.body.classList.add('imprimindo-escala');
      window.print();
    });
    window.addEventListener('afterprint', () => document.body.classList.remove('imprimindo-escala'));
    $('#botao-exportar').addEventListener('click', exportarCsv);
    $('#botao-rotina').addEventListener('click', (ev) => executarRotina(ev.currentTarget));
    $('#botao-restaurar').addEventListener('click', async () => {
      if (!window.confirm('Apagar os dados deste navegador e restaurar os dados de exemplo?')) return;
      ApiLocal.restaurar();
      estado.acoes = [];
      await carregarPainel();
      carregarAcoes({ silencioso: true });
      toast('Dados de exemplo restaurados.');
    });

    // Diálogo
    const dialogo = $('#dialogo-acao');
    $('#botao-nova-acao').addEventListener('click', abrirDialogoAcao);
    $('#botao-add-funcao').addEventListener('click', () => {
      adicionarLinhaFuncao();
      const linhas = $$('.linha-funcao');
      $('[name="funcao_nome"]', linhas[linhas.length - 1]).focus();
    });
    $('#form-acao').addEventListener('submit', salvarAcao);
    dialogo.addEventListener('click', (ev) => {
      if (ev.target === dialogo || ev.target.closest('[data-fechar-dialogo]')) dialogo.close();
      const remover = ev.target.closest('[data-remover-funcao]');
      if (remover) {
        if ($$('.linha-funcao').length > 1) remover.closest('.linha-funcao').remove();
        else toast('A ação precisa de pelo menos uma função.', 'info');
      }
    });
  }

  /* ----- Inicialização ----- */
  aplicarModo();
  ligarEventos();
  rotear();
})();
