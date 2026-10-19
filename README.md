# Escala Solidária · Inscrição e escala de voluntários

**Desafio 3 · Tecnologia para o Impacto Social: MVP Low-Code para um Problema Operacional**

👤 **Integrante:** Italo Bomfim
🔗 **Link do MVP:** https://escala-solidaria-italo.netlify.app
🔑 **Senha do Painel da coordenação (para avaliação):** `MaosDadas@Coord2026`

---

## 📝 Descrição para a entrega

**Problema identificado**
Em projetos sociais, a inscrição de voluntários para cada ação (distribuição de cestas, reforço escolar, mutirões) é feita por mensagens no WhatsApp e listas de papel. A coordenação não sabe ao certo quantas pessoas vão, sobra gente em uma função e falta em outra, contatos se perdem, ninguém é avisado quando abre uma vaga e há muitas faltas sem aviso. Isso gera retrabalho e ações desfalcadas.

**Público afetado**
- **Coordenação** do projeto social, que monta as escalas manualmente.
- **Voluntários**, que querem ajudar sem burocracia e saber se a vaga está garantida.
- **Comunidade atendida**, que depende de ações bem organizadas.

**Solução proposta**
Um sistema web em que o voluntário escolhe a ação e a função e se inscreve por formulário. Os dados vão para um banco de dados (Google Sheets) e um workflow (Google Apps Script) controla automaticamente as vagas, a lista de espera, os e-mails e os lembretes. A coordenação acompanha tudo em um painel.

**Principais funcionalidades**
- Agenda pública de ações com vagas por função em tempo real (barras de progresso).
- Formulário de inscrição com validação, máscara de telefone e consentimento LGPD.
- **Workflow de inscrição:** confere a vaga → confirma ou coloca na lista de espera → gera protocolo → e-mail ao voluntário → aviso à coordenação → alerta quando a função lota.
- **Workflow de lista de espera:** quando alguém cancela ou é marcado como cancelado, o primeiro da fila é promovido automaticamente e avisado por e-mail.
- **Workflow agendado (todo dia às 8h):** lembrete por e-mail na véspera e alerta à coordenação sobre ações com poucas inscrições.
- **Workflow de ações recorrentes:** a mesma rotina diária encerra as ações que já aconteceram, registra presença e agenda automaticamente a próxima edição (cestas a cada 14 dias, reforço escolar semanal, mutirão e campanha mensais), então a agenda nunca fica vazia.
- "Minha inscrição": o voluntário consulta o status pelo protocolo e pode liberar a vaga.
- Painel da coordenação: indicadores (confirmados, % de vagas, lista de espera, taxa de presença), pontos de atenção, tabela com busca e filtros, controle de status (Confirmada, Lista de espera, Presente, Faltou, Cancelada), exportação CSV, escala por ação para impressão, cadastro de novas ações e histórico de automações.

**Resultado esperado**
Menos tempo da coordenação montando listas, nenhuma inscrição perdida, vagas distribuídas de forma equilibrada, menos faltas graças aos lembretes e dados confiáveis de participação para prestar contas e planejar as próximas ações.

---

## 🧱 Estrutura do projeto

```
MVP/
├── index.html            → estrutura (HTML semântico, sem estilos inline)
├── css/style.css         → todo o visual (separado do HTML)
├── js/config.js          → URL do Apps Script (vazio = modo demonstração)
├── js/app.js             → interface, rotas, formulários e painel
├── assets/               → logo e ilustração
└── apps-script/
    ├── Code.gs           → backend: banco de dados + workflows
    ├── Segredo.gs        → senha do painel (não vai para o site público)
    └── appsscript.json   → manifesto (fuso horário, app da web)
```

> **Situação atual:** o site publicado está conectado a uma planilha real do Google Sheets e envia e-mails de verdade (protocolo, lista de espera, vaga liberada e lembrete da véspera). As inscrições de exemplo usam e-mails `@exemplo.org`, que nunca recebem e-mail real.

| Requisito do desafio | Onde está |
|---|---|
| Interface funcional | `index.html` + `css/style.css` + `js/app.js` |
| Formulário | Tela "Quero ser voluntário" e diálogo "Nova ação" |
| Banco de dados | Google Sheets (abas `Acoes`, `Inscricoes`, `Historico`) |
| Workflow automatizado | `apps-script/Code.gs` (inscrição, lista de espera, rotina diária) |
| Visualização/acompanhamento | Agenda pública, "Minha inscrição" e Painel da coordenação |

---

## ▶️ Modo demonstração (funciona na hora)

Com `js/config.js` vazio, o sistema roda 100% no navegador: os dados ficam no `localStorage` e os mesmos workflows são executados. Os e-mails aparecem como *simulados* no histórico de automações. Ideal para apresentar.

Para testar localmente: abra a pasta no VS Code e use a extensão **Live Server**, ou rode `npx http-server` na pasta.

---

## 🔌 Conectando o banco de dados real (Google Sheets + Apps Script)

1. Crie uma planilha em <https://sheets.new> e dê o nome **Escala Solidária**.
2. No menu da planilha: **Extensões → Apps Script**.
3. Apague o conteúdo de `Código.gs` e cole todo o arquivo [`apps-script/Code.gs`](apps-script/Code.gs). Salve.
4. Selecione a função **`configurar`** no topo e clique em **Executar**. Autorize o acesso (planilha, e-mail e gatilhos).
   → Cria as abas, ações de exemplo e o gatilho diário das 8h.
5. **Implantar → Nova implantação → tipo "App da Web"**:
   - Executar como: **Eu**
   - Quem pode acessar: **Qualquer pessoa**
6. Copie a URL gerada (termina em `/exec`) e cole em `js/config.js`:
   ```js
   window.ESCALA_CONFIG = { apiUrl: "https://script.google.com/macros/s/XXXX/exec" };
   ```
7. Senha do painel: definida em `apps-script/Segredo.gs`. Para trocar sem editar código, em **Configurações do projeto → Propriedades do script**, crie:
    - `CHAVE_COORDENACAO` → senha exigida para abrir o painel da coordenação.
    - `EMAIL_COORDENACAO` → e-mail que recebe os avisos (padrão: sua conta Google).

> Sempre que alterar o `Code.gs`, faça **Implantar → Gerenciar implantações → Editar → Nova versão** para a URL usar o código novo.

---

## 🌐 Publicando o link

**Usado neste projeto: Netlify.** Apenas os arquivos do site (`index.html`, `css/`, `js/`, `assets/`) são publicados; a pasta `apps-script/` fica fora.

```powershell
netlify deploy --prod --dir dist
```

Alternativas: arrastar a pasta `dist` em <https://app.netlify.com/drop> ou usar o GitHub Pages (**Settings → Pages → Branch `main`**).

---

## ✅ Checklist do desafio

- [x] O problema está claro (tela "Sobre o projeto")
- [x] Dá para entender quem usa (voluntário x coordenação)
- [x] O MVP funciona (conectado ao Google Sheets; modo demonstração como alternativa)
- [x] O formulário funciona, com validação
- [x] Os dados são armazenados (Google Sheets)
- [x] O workflow principal funciona (inscrição → vaga → e-mail real com protocolo)
- [x] Dá para visualizar e acompanhar os dados (agenda, consulta, painel com senha)
- [x] Integrante identificado (rodapé e seção "Equipe")
- [x] Link publicado e testado

---

Desenvolvido por **Italo Bomfim**.
