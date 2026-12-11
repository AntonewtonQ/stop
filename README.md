# jogastop

O `jogastop` é uma versão online do clássico jogo Stop, criada em Angola para
jogar em grupo. Em cada rodada, os jogadores preenchem categorias com respostas
que começam pela letra sorteada antes que o tempo termine ou alguém grite STOP.

## Estado actual

O projecto já possui um MVP online jogável:

- landing page responsiva alinhada à identidade visual;
- interface disponível em português, inglês e francês;
- PWA instalável em Android, iPhone e computadores compatíveis;
- manifesto, ícones próprios e modo standalone;
- service worker com cache da interface e fallback offline;
- aviso de instalação adaptado para Android e iPhone;
- idioma escolhido individualmente e persistido no navegador;
- identificação do jogador pelo nome;
- escolha de avatar visual persistido na sessão e apresentado durante a partida;
- escolha de cor de perfil sincronizada entre jogadores;
- temas Clássico, Atlântico, Kizomba e Neon persistidos individualmente;
- criação de salas com código único;
- entrada numa sala existente por código ou convite;
- lobby sincronizado entre navegadores e dispositivos ligados ao mesmo servidor;
- presença online/offline sincronizada entre jogadores;
- recuperação automática da sessão após fechar e reabrir o navegador;
- aviso visual de ligação perdida com tentativa de reconexão;
- período de graça antes de marcar jogadores como offline;
- lista de jogadores e identificação do anfitrião;
- transferência automática do anfitrião e comandante quando ficam offline;
- configuração de categorias prontas ou personalizadas, duração e número de
  rodadas pelo anfitrião;
- ordem de comandantes definida pela entrada dos jogadores;
- número de rodadas automático pelo total de jogadores ou fixado entre `1` e
  `19` pelo anfitrião;
- rotação cíclica dos comandantes quando existem mais rodadas do que jogadores;
- escolha manual da letra pelo comandante corrente;
- bloqueio de letras já utilizadas;
- início sincronizado das rodadas;
- relógio regressivo e barra de progresso;
- persistência das respostas por jogador;
- botão STOP disponível para quem preencher todas as categorias;
- o primeiro STOP aceite termina a rodada para todos;
- encerramento automático quando o tempo termina;
- sons para início da rodada, últimos cinco segundos e STOP;
- controlo individual para activar ou desactivar sons;
- validação automática através de um léxico local por categoria;
- identificação de respostas duvidosas;
- votação sincronizada das respostas duvidosas pelos restantes jogadores;
- jogadores offline deixam de bloquear votações pendentes;
- recálculo automático da pontuação após cada decisão;
- bloqueio da próxima rodada enquanto existirem votações pendentes;
- cálculo de `0`, `5`, `10` e `20` pontos;
- resultados por categoria e jogador;
- classificação acumulada entre rodadas;
- início da rodada seguinte;
- classificação final apresentada automaticamente a todos no fim da partida;
- classificação final e revanche mantendo sala, regras e jogadores;
- convite directo para WhatsApp no lobby;
- estados para sala inexistente, entrada tardia e espera pelo comandante.
- API HTTP para todas as operações da partida;
- actualizações realtime através de Server-Sent Events com consulta periódica
  como fallback entre instâncias;
- Turso/libSQL em produção e SQLite local para salas, jogadores, rodadas,
  respostas e votos;
- limpeza automática e configurável de salas antigas;
- Vercel Web Analytics para métricas anónimas de visitas;
- autorização das acções através de tokens privados de sessão.
- testes automatizados das regras, SQLite, APIs, SSE e fluxo multiplayer.
- configurações Vercel e Render com health check e limpeza programada.

O validador é deliberadamente conservador: respostas presentes no léxico local
da categoria são aceites automaticamente; respostas que começam pela letra
correcta, mas ainda não constam do léxico, são enviadas para votação. O léxico
actual inclui uma base inicial em português, inglês e francês e pode ser
expandido em `lib/game/word-validation.ts`.

## Fluxo jogável

1. O jogador escreve o nome na página inicial.
2. Cria uma sala ou entra numa sala existente.
3. No lobby, o anfitrião configura categorias prontas ou personalizadas, tempo
   e número de rodadas.
4. Outros jogadores entram através do código ou convite.
5. O anfitrião, primeiro comandante activo, escolhe uma letra ainda não utilizada.
6. A escolha inicia a rodada e o relógio para todos.
7. Todos preenchem as respostas antes do tempo terminar.
8. O primeiro jogador a preencher tudo pode gritar STOP e encerrar a rodada
   para todos.
9. As respostas conhecidas são validadas automaticamente.
10. Os restantes jogadores votam nas respostas duvidosas.
11. A pontuação e a classificação são recalculadas após cada decisão.
12. O comando passa ao jogador seguinte, que escolhe uma nova letra.
13. A partida termina depois de completar o número de rodadas definido.
14. O anfitrião pode iniciar uma revanche com os mesmos jogadores.

## Desafio do dia, semana temática e Kuduro

- `/desafio`: uma letra e 5 categorias iguais para todos, 60 segundos, uma
  tentativa por dispositivo e por dia (sem login). Pontuação calculada no
  servidor: +10 confirmada, +5 por confirmar, bónus de velocidade só com tudo
  confirmado. Ranking do dia, sequência de dias, partilha estilo Wordle.
- Semana temática: a categoria da semana entra em todos os desafios e vale a
  dobrar; Top da semana com distintivos Top 3/10/50.
- "As tuas letras": melhor pontuação por letra e estatuto Expert.
- Multijogador: letra aleatória, 120 s, contagem 3-2-1, melhores respostas,
  reacções com emojis e avanço automático após as votações.
- Tema por defeito: Kuduro (cores da bandeira e padrão inspirado em sona).

## Chat de voz

As salas têm chat de voz ponto a ponto: o áudio vai directamente entre os
navegadores dos jogadores (WebRTC), sem servidor de voz. O áudio não passa pela
nossa API nem é gravado.

- Ao entrar na sala, cada jogador fica na chamada a ouvir, com o microfone
  desligado. «Sair da voz» desliga-a e a escolha fica guardada no navegador.
- O microfone só liga com um toque. O comandante da ronda (o anfitrião, no
  lobby) vê o botão «Falar com a sala»; os outros têm o botão do microfone.
  No máximo 5 microfones ligados ao mesmo tempo.
- Só há ligação entre dois navegadores quando pelo menos um deles fala: quem
  ouve não se liga a quem também só ouve. Assim uma sala de 20 aguenta-se.

- Os navegadores combinam a ligação pelo canal da sala no Supabase Realtime
  (`voice:<código>`). Cada mensagem é assinada com uma chave que só
  `POST /api/rooms/[code]/voice` entrega a jogadores autenticados da sala.
- Quando uma rede não permite a ligação directa (comum em dados móveis), o
  áudio passa pelo TURN da Cloudflare. A mesma rota emite credenciais TURN
  de curta duração.

1. Na Cloudflare, abre *Realtime → TURN Server* e cria uma chave TURN.
2. Define `CLOUDFLARE_TURN_KEY_ID` e `CLOUDFLARE_TURN_API_TOKEN` na Vercel,
   além das variáveis `NEXT_PUBLIC_SUPABASE_*`. Sem elas o botão de voz fica
   escondido (para desenvolvimento local sem TURN basta `VOICE_SIGNING_SECRET`).

## Anúncios (AdSense)

A página inicial tem dois blocos `<AdSlot>` (entre os destaques e a pontuação,
e antes do rodapé). Cria dois blocos *Anúncio de display* responsivos no
AdSense e define `NEXT_PUBLIC_ADSENSE_SLOT_HOME_MIDDLE` e
`NEXT_PUBLIC_ADSENSE_SLOT_HOME_BOTTOM` com os respectivos `data-ad-slot`. Um
bloco sem id não é apresentado. As páginas de jogo não têm anúncios.

## Testar localmente

Instala as dependências e inicia o servidor:

```bash
npm install
npm run dev
```

Depois:

1. Abre `http://localhost:3000`.
2. Escreve um nome e cria uma sala.
3. Copia o convite no lobby.
4. Abre o convite noutra aba e entra com outro nome.
5. Como anfitrião, prepara a partida e escolhe a primeira letra.

As salas sincronizam imediatamente jogadores, configurações, STOP, resultados,
votos e mudanças de rodada através de Server-Sent Events. As respostas ficam
privadas durante o relógio e são sincronizadas com os resultados após o STOP.
Para testar entre dispositivos, abre o endereço de rede apresentado pelo
`npm run dev`.

## Instalar no telemóvel

Em produção, o `jogastop` pode ser instalado como aplicação:

- no Android/Chrome, usa o botão **Instalar** apresentado pela aplicação ou a
  opção **Instalar aplicação** do navegador;
- no iPhone/Safari, toca em **Partilhar** e depois em
  **Adicionar ao ecrã principal**;
- depois da instalação, o jogo abre em modo standalone, sem a barra do
  navegador.

O service worker guarda apenas a interface pública e recursos estáticos. As
APIs, salas e respostas nunca são guardadas em cache, preservando o estado
realtime da partida. Quando não existe ligação, a interface instalada abre e
mostra o estado de reconexão até a internet voltar.

## Backend e persistência

O backend utiliza Route Handlers do Next.js e escolhe a base de dados através
do ambiente:

- com `TURSO_DATABASE_URL`, utiliza Turso/libSQL;
- com `DATABASE_URL` e sem `TURSO_DATABASE_URL`, utiliza PostgreSQL como fallback;
- sem URLs remotas, utiliza SQLite nativo do Node em `data/jogastop.db`;
- jogadores, rodadas, respostas, desafios e votos possuem tabelas próprias;
- cada mutação é validada pelo servidor e executada numa transacção;
- no Turso, cada mutação usa uma transacção `write` para serializar alterações
  de sala e evitar conflitos entre acções simultâneas;
- a ligação PostgreSQL continua disponível como fallback de rollback;
- o esquema Turso/libSQL é criado automaticamente na primeira ligação;
- tokens privados autorizam as acções e são guardados como hashes SHA-256;
- a identidade do jogador é guardada em `localStorage` e recuperada ao reabrir
  o navegador;
- o servidor publica notificações SSE imediatamente após cada alteração visível;
- o cliente consulta a sala periodicamente como fallback para ambientes
  distribuídos como a Vercel;
- o cliente recupera automaticamente o estado ao reconectar;
- a página inicial permite retomar a última sala guardada;
- cada sessão envia um heartbeat autenticado e entra num período de graça de
  `35` segundos antes de ficar offline;
- a janela de presença permite actualizar a página sem perder o comando;
- se o anfitrião ou comandante ficar offline, a liderança passa ao próximo
  jogador online sem devolver o controlo automaticamente ao reconectar;
- cada sala suporta até `19` jogadores, um por letra jogável;
- dispositivos e navegadores diferentes conseguem jogar através do mesmo servidor;
- actualizar a página mantém a sala e a sessão da aba;
- `JOGASTOP_DATABASE_PATH` permite definir outro caminho para o ficheiro SQLite;
- salas abandonadas são removidas após `24` horas e partidas concluídas após
  `168` horas, por padrão;
- salas com jogadores online recentes nunca são removidas pela limpeza.

O SQLite é adequado para desenvolvimento, demonstração e uma única instância do
servidor. O Turso/libSQL é a persistência recomendada para produção na Vercel.

## Publicar gratuitamente

### Vercel

A aplicação está preparada para a **Vercel Hobby** com Turso/libSQL em
`https://jogastop.ao`. O ficheiro `vercel.json` activa uma limpeza diária às
`03:00 UTC`, e a sincronização periódica mantém as salas consistentes quando
pedidos da mesma partida chegam a instâncias diferentes.

1. Envia estas alterações para o GitHub.
2. Na [Vercel](https://vercel.com/), escolhe **Add New → Project** e importa o
   repositório do `jogastop`.
3. Mantém o framework detectado como **Next.js** e o build padrão.
4. Em **Environment Variables**, adiciona para `Production`:
   - `TURSO_DATABASE_URL` com a URL libSQL da base Turso;
   - `TURSO_AUTH_TOKEN` com um token de acesso à base Turso;
   - `CRON_SECRET` com um segredo longo para a limpeza diária;
   - `MAINTENANCE_SECRET` com outro segredo longo para limpezas manuais;
   - `ADMIN_PASSWORD` com a palavra-passe usada para entrar em `/admin`;
   - `ROOM_RETENTION_ACTIVE_HOURS=24`;
   - `ROOM_RETENTION_FINISHED_HOURS=168`;
   - `ROOM_CLEANUP_INTERVAL_MINUTES=15`.
5. Garante que o domínio `jogastop.ao` está ligado ao projecto na Vercel.
6. Publica e abre `https://jogastop.ao/api/health`. A resposta deve incluir
   `"database":"turso"`.
7. Cria uma sala e testa a entrada através de outro navegador ou telemóvel.

A Vercel utiliza Node.js `24.x`, executa o Cron apenas no deployment de
produção e envia automaticamente `Authorization: Bearer <CRON_SECRET>`. Sem
`TURSO_DATABASE_URL` ou `DATABASE_URL`, o backend recusa iniciar na Vercel para
impedir perda de salas num SQLite temporário.

### Render

Também é possível publicar no **Render Free** como um único Web Service Node.js.
Esta opção mantém todas as ligações SSE na mesma instância.

1. Envia o repositório para o GitHub.
2. Cria uma conta em [Render](https://render.com/).
3. No dashboard, escolhe **New → Blueprint**.
4. Liga o repositório do `jogastop`.
5. Cria uma base no [Turso](https://turso.tech/) e copia `TURSO_DATABASE_URL`
   e `TURSO_AUTH_TOKEN`.
6. Confirma o serviço definido em `render.yaml`, escolhe o plano **Free** e
   define as variáveis Turso.
7. Depois do deploy, abre a URL atribuída pelo Render.
8. Confirma o estado do servidor em `/api/health`.

O Blueprint executa `npm ci && npm run build`, inicia `npm run start`, utiliza
Node.js `24.14.1` e utiliza Turso quando `TURSO_DATABASE_URL` estiver definida.

### Configurar Turso

1. No Turso, cria uma base de dados para produção.
2. Copia a URL libSQL da base para `TURSO_DATABASE_URL`.
3. Cria/copia um token de acesso e define `TURSO_AUTH_TOKEN` no alojamento.
4. Confirma que os segredos de manutenção possuem valores longos e privados.
5. Faz um novo deploy e abre `/api/health`; a primeira ligação cria o esquema e
   a resposta deverá apresentar `"database":"turso"`.
6. Cria uma sala de teste, faz outro deploy e confirma que a sala continua
   disponível.

Não coloques `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `DATABASE_URL`,
`CRON_SECRET`, `MAINTENANCE_SECRET` ou `ADMIN_PASSWORD` no Git. O ficheiro
`.env.example` documenta as variáveis sem expor segredos.

As salas existentes no SQLite temporário do alojamento não são copiadas
automaticamente para o Turso. A activação causa um reset único das salas abertas;
as salas criadas depois disso passam a sobreviver a reinícios e deploys.

### Limpeza de salas antigas

A limpeza roda automaticamente durante o tráfego, no máximo uma vez a cada
`ROOM_CLEANUP_INTERVAL_MINUTES`. Na Vercel, o Cron definido em `vercel.json`
também envia um `GET` diário autenticado com `CRON_SECRET`.

Para outro alojamento, configura um serviço cron externo para enviar um `POST`
periódico para:

```text
https://jogastop.onrender.com/api/maintenance/cleanup
```

Com o cabeçalho:

```text
Authorization: Bearer <MAINTENANCE_SECRET>
```

Variáveis disponíveis:

- `ROOM_RETENTION_ACTIVE_HOURS=24` — retenção de salas abandonadas;
- `ROOM_RETENTION_FINISHED_HOURS=168` — retenção de partidas concluídas;
- `ROOM_CLEANUP_INTERVAL_MINUTES=15` — intervalo da limpeza oportunística.
- `POSTGRES_CONNECTION_TIMEOUT_MS=30000` — opcional, usado apenas no fallback PostgreSQL.
- `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` — opcionais;
  com as duas, as mudanças de sala e os sinais do chat rápido chegam pelo
  Supabase Realtime (Broadcast) e o servidor deixa de consultar a base de dados
  para tempo real. São públicas e entram no bundle do browser: define-as antes
  do build. Os canais só transportam sinais ("mudou, vai buscar"); o estado
  vem sempre da API. Sem elas, o jogo usa o stream SSE com polling.
- `SUPABASE_SECRET_KEY` — opcional; chave usada pelo servidor para enviar os
  sinais em vez da chave publicável.
- `DATABASE_CA_CERT` — opcional; certificado (PEM) da autoridade do fornecedor
  PostgreSQL. Obrigatório no Supabase: transfere-o em *Database Settings → SSL
  Configuration*. Com ele, o servidor é verificado contra esse certificado e os
  parâmetros SSL da `DATABASE_URL` são ignorados. No Supabase, usa como
  `DATABASE_URL` o endereço do pooler em modo transacção (porta 6543).

### Limitações da beta gratuita

- na Vercel Hobby, o Cron executa no máximo uma vez por dia e pode iniciar
  dentro da hora configurada;
- funções e streams SSE possuem duração limitada e reconectam automaticamente;
- o broker SSE em memória não atravessa instâncias da Vercel, por isso o
  fallback periódico pode levar até cerca de `3` segundos para reflectir uma
  acção;
- no Render Free, o serviço pode adormecer depois de períodos sem pedidos e o
  primeiro acesso seguinte pode demorar;
- partidas activas mantêm pedidos de presença, reduzindo a possibilidade de o
  serviço adormecer durante o jogo;
- depois da primeira visita, a PWA abre a interface guardada imediatamente e
  mostra o loading do `jogastop` enquanto o serviço volta a responder;
- no primeiro acesso após o serviço adormecer, a página temporária do Render
  ainda pode aparecer porque é servida antes de o código da aplicação arrancar;
- para notificações instantâneas entre múltiplas instâncias, ainda será
  necessário migrar o broker SSE para Redis/Pub/Sub, como Upstash Redis.

## API

- `POST /api/rooms` — cria uma sala;
- `GET /api/rooms/[code]` — carrega o estado público da sala;
- `POST /api/rooms/[code]/join` — adiciona um jogador;
- `POST /api/rooms/[code]/actions` — executa acções autenticadas da partida.
- `POST /api/rooms/[code]/presence` — actualiza presença e reconcilia liderança;
- `GET /api/rooms/[code]/events` — mantém o canal SSE realtime da sala.
- `GET /api/health` — valida o processo Node e a ligação à base de dados.
- `GET /api/admin/summary` — alimenta o painel interno `/admin` com Bearer
  através de `ADMIN_PASSWORD` ou `MAINTENANCE_SECRET`.
- `GET|POST /api/maintenance/cleanup` — remove salas antigas com autorização
  Bearer através de `CRON_SECRET` ou `MAINTENANCE_SECRET`.

As acções incluem configuração, início, escolha da letra, respostas, STOP,
votos, próxima rodada, fim da partida e revanche.

## Base de dados

O mesmo esquema é criado automaticamente em SQLite, Turso/libSQL ou PostgreSQL:

- `rooms` — estado e configuração das salas;
- `players` — jogadores, ordem de entrada e tokens de sessão protegidos;
- `rounds` — letras, comandantes, relógio e resultados;
- `answers` — respostas e pontuação por categoria;
- `challenges` — respostas duvidosas;
- `votes` — votos individuais sobre respostas duvidosas.

## Regras de pontuação

- `0` — resposta vazia ou que não começa pela letra da rodada;
- `0` provisório — resposta duvidosa enquanto aguarda votação;
- `+20` — resposta correcta e única na categoria;
- `+10` — resposta correcta, com palavras diferentes das restantes;
- `+5` — resposta repetida por dois ou mais jogadores.

Jogadores não podem votar nas próprias respostas. A votação termina quando
todos os jogadores online elegíveis votam; a maioria aprova e um empate rejeita
a resposta. Quando não existe nenhum jogador elegível, a resposta é aprovada
automaticamente para não bloquear a partida.

## Comandantes e letras

- o criador da sala é o primeiro comandante enquanto permanecer online;
- a ordem seguinte respeita a ordem de entrada na sala;
- o comando roda entre os jogadores online até completar as rodadas definidas;
- jogadores offline são movidos na ordem ou substituídos por alguém online;
- o comandante escolhe a letra da rodada;
- qualquer jogador pode gritar STOP depois de preencher todas as categorias;
- o primeiro STOP aceite pelo servidor termina a rodada para todos;
- uma letra utilizada deixa de estar disponível durante a partida;
- por padrão, o número de rodadas acompanha o número de jogadores;
- o anfitrião pode fixar entre `1` e `19` rodadas antes de iniciar;
- quando há mais rodadas do que jogadores, a ordem de comando recomeça.

## Stack

- Next.js `16.2.7` com App Router
- React `19.2.4`
- Node.js `24` com SQLite nativo
- Turso/libSQL em produção
- SQLite em desenvolvimento e testes
- TypeScript
- Tailwind CSS v4
- shadcn/ui `4.11.0`
- Radix UI
- Lucide React
- Sonner
- Vitest
- Playwright

O shadcn/ui utiliza o preset Nova. As primitivas acessíveis são personalizadas
pelos tokens visuais do `jogastop`.

## Estrutura

```text
app/
  api/rooms/                Endpoints HTTP da partida
  page.tsx                 Página inicial
  sala/[code]/             Rota dinâmica da sala
  globals.css              Tokens globais e integração shadcn

components/
  brand/                   Logótipo e elementos da marca
  landing/                 Secções e interacções da landing page
  game/                    Lobby, jogadores, sala e primeira rodada
  ui/                      Primitivas shadcn/ui

lib/
  game/constants.ts        Categorias, tempos, letras e cores
  game/engine.ts           Regras puras executadas no servidor
  game/scoring.ts          Comparação e cálculo de pontuação
  game/storage.ts          Cliente HTTP e sessão privada da aba
  game/types.ts            Tipos do domínio
  game/use-room.ts         Sincronização reactiva via SSE
  game/word-validation.ts  Léxico local e normalização de respostas
  server/database.ts       Selecção e health check de SQLite, Turso e PostgreSQL
  server/realtime.ts       Broker SSE por sala
  server/room-repository.ts Escolha e limpeza da persistência
  server/room-repository-turso.ts Persistência Turso/libSQL
  server/room-repository-postgres.ts Persistência PostgreSQL de fallback
  server/room-repository-sqlite.ts Persistência SQLite local
  server/room-view.ts      Visão pública/privada da sala
  utils.ts                 Utilitários partilhados

render.yaml                Blueprint gratuito para Render
```

## Identidade visual

- Azul petróleo: `#0F2D3D`
- Âmbar: `#F0B24A`
- Conceito: velocidade, categorias, competição e pontuação
- Tom: enérgico, simples e próximo

Os tokens visuais vivem em `app/globals.css`. O logótipo vetorial reutilizável
está em `components/brand/logo.tsx`.

## Comandos

```bash
npm run dev       # servidor de desenvolvimento
npm run lint      # ESLint
npm run test      # testes unitários e de integração com Vitest
npm run test:e2e  # fluxo multiplayer real em Chromium com Playwright
npm run test:all  # executa toda a suíte automatizada
npm run build     # build de produção com Webpack
npm run start     # executar o build de produção
npx tsc --noEmit  # validação TypeScript
```

## Testes automatizados

A suíte utiliza bases SQLite temporárias e nunca altera `data/jogastop.db`:

- `tests/game/` cobre pontuação, validação, letras, rodadas e comandantes;
- `tests/server/` cobre persistência, tokens, presença, Route Handlers e SSE;
- `e2e/` abre dois contextos de navegador e valida entrada por convite,
  sincronização realtime, transferência de anfitrião e início da rodada.

Antes da primeira execução E2E, instala o navegador do Playwright:

```bash
npx playwright install chromium
```

## Próximo marco

Evoluir o MVP online:

1. adicionar rate limiting e limites de payload;
2. migrar o broker SSE para Redis/Pub/Sub para notificações instantâneas entre
   múltiplas instâncias;
3. substituir o léxico inicial por um serviço de validação expansível;
4. criar histórico consultável de partidas e classificação;
5. permitir recuperar uma sessão noutro dispositivo;
6. adicionar autenticação opcional e perfis.

## Nota sobre Next.js

Este projecto utiliza Next.js 16, que possui diferenças importantes em relação
a versões anteriores. Antes de alterar APIs ou convenções do framework, consulta
os guias locais em `node_modules/next/dist/docs/`.
