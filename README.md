# Escala Solidária

Projeto desenvolvido por Italo Bomfim para o Desafio 3 da disciplina Tecnologia para o Impacto Social (MVP Low-Code para um Problema Operacional).

Link do MVP: https://escala-solidaria-italo.netlify.app

Para entrar na Área da coordenação, use a senha `MaosDadas@Coord2026`.

## O problema

Em muitos projetos sociais, a inscrição de voluntários para cada ação, como uma distribuição de cestas, um reforço escolar ou um mutirão, ainda acontece por mensagens no WhatsApp e listas de papel. Na prática, a coordenação nunca sabe direito quantas pessoas vão aparecer. Sobra gente em uma função e falta em outra, contatos se perdem no meio das conversas, ninguém é avisado quando uma vaga abre e muita gente falta sem avisar. Isso gera retrabalho e ações desfalcadas.

## Quem é afetado

A coordenação do projeto, que hoje monta as escalas na mão. Os voluntários, que querem ajudar sem burocracia e precisam saber se a vaga deles está garantida. E a comunidade atendida, que depende de ações bem organizadas para ser bem atendida.

## A solução

Criei um site onde o voluntário escolhe a ação, escolhe a função em que quer ajudar e se inscreve por um formulário. As inscrições ficam salvas em uma planilha do Google Sheets, que funciona como banco de dados, e um script no Google Apps Script cuida das automações: confere se ainda tem vaga, confirma a inscrição ou coloca a pessoa na lista de espera, manda os e-mails e envia os lembretes. A coordenação acompanha tudo por um painel protegido por senha.

## O que o sistema faz

- Mostra a agenda das próximas ações com as vagas de cada função, atualizadas a cada inscrição.
- Tem um formulário de inscrição com validação dos campos e autorização de uso dos dados (LGPD).
- Quando alguém se inscreve, o sistema verifica a vaga, confirma ou coloca na lista de espera, gera um protocolo, envia um e-mail para o voluntário e avisa a coordenação.
- Se um voluntário cancela, o primeiro da lista de espera é confirmado automaticamente e recebe um e-mail.
- Todo dia às 8h roda uma rotina que manda lembrete para quem tem ação no dia seguinte e avisa a coordenação quando uma ação está com poucas inscrições.
- A mesma rotina encerra as ações que já aconteceram e agenda a próxima edição das ações que se repetem, então a agenda nunca fica vazia.
- O voluntário pode consultar a própria inscrição pelo protocolo e liberar a vaga se não puder ir.
- No painel, a coordenação vê os indicadores (confirmados, vagas preenchidas, lista de espera e taxa de presença), busca e filtra inscrições, muda o status (presente, faltou, cancelada), exporta tudo em CSV, imprime a escala de cada ação, cadastra novas ações e vê o histórico de tudo o que as automações fizeram.

## Resultado esperado

Menos tempo da coordenação montando listas, nenhuma inscrição perdida, vagas mais bem distribuídas entre as funções, menos faltas por causa dos lembretes e dados confiáveis de participação para prestar contas e planejar as próximas ações.

## Como o projeto está organizado

```
index.html            estrutura da página (HTML semântico)
css/style.css         todo o visual, separado do HTML
js/app.js             telas, formulários e painel
js/config.js          endereço do Apps Script
assets/               logo e ilustração
apps-script/Code.gs   banco de dados e automações
apps-script/appsscript.json   configurações do Apps Script
```

O site publicado está ligado a uma planilha real e envia e-mails de verdade. As inscrições de exemplo usam endereços `@exemplo.org`, que nunca recebem e-mail, para não mandar mensagem para ninguém por engano.

A senha do painel fica em um arquivo `Segredo.gs` que existe só dentro do Apps Script e não foi enviado para este repositório.

## Como rodar por conta própria

Se o `js/config.js` estiver com o endereço vazio, o site funciona em modo demonstração: os dados ficam salvos no próprio navegador e os e-mails aparecem como simulados no histórico. Para testar no computador, basta abrir a pasta com a extensão Live Server do VS Code ou rodar `npx http-server`.

Para ligar a uma planilha de verdade:

1. Crie uma planilha no Google Sheets e abra Extensões > Apps Script.
2. Cole o conteúdo de `apps-script/Code.gs` e crie um arquivo `Segredo.gs` com a linha `const CHAVE_PADRAO = 'sua-senha';`.
3. Execute a função `configurar` uma vez e autorize o acesso. Ela cria as abas, algumas ações de exemplo e o gatilho diário das 8h.
4. Vá em Implantar > Nova implantação > App da Web, com "Executar como: eu" e "Quem pode acessar: qualquer pessoa".
5. Copie o endereço que termina em `/exec` e coloque em `js/config.js`.

Sempre que o `Code.gs` mudar, é preciso atualizar a implantação para o endereço passar a usar o código novo.

O site está publicado no Netlify. Só os arquivos do site vão para lá; a pasta `apps-script` fica de fora.
