# NexoCRM — base de conhecimento

CRM multiempresa (multi-tenant) em produção em https://crm.aria.social.br, usado pela V4 NK & Co.
Consulte este arquivo antes de mudar regras de negócio, publicar ou mexer em dados.
Dados de acesso ao servidor e o passo a passo exato de deploy ficam em `CLAUDE.local.md` (fora do git).

## Mantendo este arquivo

- Ao terminar uma tarefa que muda uma regra de negócio, integração, infraestrutura ou procedimento, atualize este arquivo na mesma tarefa (e inclua a mudança no commit).
- Informações de servidor, credenciais ou caminhos da máquina do usuário vão em `CLAUDE.local.md`, nunca aqui. Nunca escreva tokens ou senhas em nenhum dos dois.
- Registre o que não dá para deduzir lendo o código: o porquê das regras, armadilhas encontradas, decisões do usuário. Corrija ou remova o que ficar desatualizado em vez de acumular.

## Tecnologias

| Camada | Stack |
|---|---|
| Frontend (`frontend/`) | Next.js 14.1 (App Router), React 18, TypeScript, Tailwind + componentes próprios em `src/components/ui` (Radix Dialog, lucide-react), TanStack Query v5, axios |
| Backend (`backend/`) | Node 20, Express 4, TypeScript (compila para `dist/`), Prisma 5, JWT (`jsonwebtoken`), bcryptjs |
| Banco | MySQL no AWS RDS (`nexocrm`), migrações Prisma em `backend/prisma/migrations` |
| Infra | EC2 Ubuntu com Docker Compose (`docker-compose.prod.yml`): containers `nexocrm-backend` (3001), `nexocrm-frontend` (3000) e `nexocrm-caddy` (HTTPS; `/api/*` → backend, resto → frontend) |
| Integração | n8n em https://n8n.aria.social.br (cadastro automático de leads, ver abaixo); 3C Plus para ligações (API4Com como legado, ver abaixo) |

Não há testes automatizados nem ESLint configurado (`next lint` abre um assistente interativo). A validação é o TypeScript.

## Estrutura e convenções

- Backend: cada módulo em `backend/src/modules/<nome>/` com `routes → controller → service → repository`. Respostas por `sendSuccess` / `sendPaginated` (`src/utils/response.ts`), erros por classes em `src/utils/errors.ts`.
- Autenticação: middleware `authenticate` coloca `req.user` (`id, email, name, role, tenantId, companyName`) a partir do JWT; `requireAdmin` restringe a `ADMIN`. `requireAdmin` responde **401**, e o frontend desloga o usuário em qualquer 401.
- Escopo de dados: quase tudo é filtrado por empresa com `user: { tenantId }`. Clientes, negociações e pipeline são compartilhados por todos os usuários da empresa.
- Frontend: telas em `frontend/src/modules/<nome>/*-view.tsx`, rotas em `src/app/(dashboard)/<rota>/page.tsx`. API via `src/lib/api.ts` (baseURL `/api`, token em `localStorage` `nexo_token` / `nexo_user`).
- Nome da empresa exibido (barra lateral, título da aba, dashboard, tela de login) = `tenants.name`, copiado para o JWT e para `nexo_user` no login. Não há tela para editar; hoje muda por migração de dados, e os usuários só veem o nome novo depois de sair e entrar de novo.
- React Query com `staleTime` de 30s. O cache é limpo no login (`login-form.tsx`) e no logout (`use-auth.ts`); sem isso um usuário via dados do anterior.
- Para escolher cliente use `ClientPicker` (`src/components/ui/client-picker.tsx`: busca no servidor e paginação). `/clients` limita `limit` a 100; não crie selects com uma lista fixa de clientes.
- Comentários no código em inglês; interface em português.

## Regras de negócio

### Clientes e duplicados
- Criar cliente cria automaticamente uma negociação na primeira etapa do pipeline (menor `order`), com valor 0 e o nome do cliente.
- `POST /clients` não duplica: se a empresa já tem cliente com o mesmo `placeId` (Google), ou o mesmo CNPJ (comparado sem zeros à esquerda) **e** o mesmo telefone (só dígitos), devolve o existente com status 200 e não cria outra negociação. CNPJ sozinho não basta porque redes (ex.: Droga Raia) têm o mesmo CNPJ em várias filiais.
- Em 23/09/2026 foram removidos 229 clientes duplicados e 228 negociações automáticas sem uso. Backup no servidor em `~/backup-clients-deals-2026-09-23.json`.

### Leads do n8n
- Workflow "Leads Google Meu Negócio (Outscraper -> Sheets)" (id `SUFTfL8P0z3l24t1`), a cada 2 horas: busca empresas no Outscraper, procura o CNPJ na Casa dos Dados (descarta quem não tem), grava no Google Sheets e faz `POST https://crm.aria.social.br/api/clients` com `placeId`.
- Autentica com um JWT **sem expiração** do usuário Renato Kuroe (admin), escrito no cabeçalho do nó "CRM - Criar Cliente" (escolha do usuário). Trocar o `JWT_SECRET` do servidor invalida esse token e desloga todos os usuários.
- Em 01/12/2026 o workflow estava **desativado** (última edição em 28/10/2026, nenhuma execução recente; só 1 cliente novo no CRM em 10 dias). Reativar gasta créditos do Outscraper e da Casa dos Dados: só com o aval do usuário.
- Editar o workflow pela ferramenta do n8n só salva um rascunho: é preciso publicar para a versão ativa mudar.
- Qualquer campo novo enviado pelo n8n precisa existir no backend antes: o cadastro repassa o corpo para o Prisma, e um campo desconhecido gera erro.

### Ligações (3C Plus)
- Desde 01/12/2026 a 3C Plus (conta `nkmarketing.3c.plus`, empresa NK Assessoria de Marketing) substitui a API4Com. Basta `THREECPLUS_API_TOKEN` estar preenchido no servidor; vazio, o botão volta a usar a API4Com (código mantido em `api4com.client.ts`).
- Botão "Ligar" (ícone de telefone) na lista de clientes, nos cards do pipeline e nas ações do dia do tipo Ligação. Componentes `CallButton` e `CallHistory` em `frontend/src/components/ui/`; backend em `backend/src/modules/calls/`.
- Tokens da 3C Plus: o token pessoal (`api_token` de um usuário) foi descontinuado em 01/11/2026 e responde 401. Tokens de serviço têm papel fixo (Gestor, Supervisor ou Agente), aparecem completos só na criação e revogar não tem volta. Um token com papel **Agente** age em nome de qualquer agente ativo com o cabeçalho `X-Agent-Id: <id do agente>` (ex.: `GET /me`, `/agent/campaigns`, `/agent/login`). O usuário "Renato Kuroe" (1001) na 3C Plus é **gestor** e não entra em campanha; o agente dele é "SDR - Renato" (1005). O plano só permite 1 agente logado por vez (`/agent/login` responde 422 "limite máximo de agentes simultâneos").
- O token é um **token de serviço com papel de gestor**, um só para o servidor todo, enviado como `?api_token=`. Serve só para a empresa NK; se outra empresa do CRM usar ligações, o token terá de passar a ser por empresa.
- **Telefone embutido e login automático (desde 01/12/2026)**, ativos quando `THREECPLUS_AGENT_TOKEN` (token de serviço papel Agente), `THREECPLUS_DOMAIN` e `THREECPLUS_MANUAL_CAMPAIGN_ID` (hoje 321110, "Campanha Padrão") estão preenchidos. O componente `Softphone` (`frontend/src/components/layout/softphone.tsx`, no layout do dashboard) embute `https://nkmarketing.3c.plus/extension?api_token=<token de agente>&X-Agent-Id=<id>`: é o softphone WebRTC da 3C Plus, que registra o ramal e atende sozinho a perna do agente. Ele só conecta depois que o navegador libera o microfone (o navegador interno do app Claude bloqueia microfone; teste no Chrome) e precisa ficar montado (recolher só diminui a altura). **O token de agente vai para o navegador do usuário** dentro dessa URL e age por qualquer agente da conta (só ações de agente); aceito pelo usuário para uma equipe pequena. A 3C Plus marca `frame-ancestors https:` em modo só relatório: o CRM precisa estar em HTTPS se isso passar a valer.
- Ao clicar em Ligar, `ensureAgentReady` (`threecplus.agent.ts`) loga o agente na campanha em modo manual (`POST /agent/login`) se ele estiver deslogado e espera até 12 s ele aparecer como online; sem o softphone registrado, a 3C Plus aceita o login (204) mas descarta em silêncio. Recusa se o agente estiver em ligação, pós-atendimento ou pausa. Status dos agentes (enum `AgentStatus` do app da 3C Plus): 1 livre, 3 pós-atendimento, 4 modo manual pronto, 5/22 em ligação manual, 6 pausa, 21 pós-atendimento manual.
- O painel do telefone consulta `GET /api/calls/agent-state` a cada 3 s (lista de agentes online com cache de 2 s no backend), mostra Desligar durante a ligação (`POST /api/calls/hangup` → `/agent/call/{id}/hangup`) e, no pós-atendimento, as qualificações da campanha (`GET /api/calls/qualifications`) → `POST /api/calls/qualify` → `/agent/manual_call/{id}/qualify`, salva a qualificação na ligação e aplica a regra de etapa. O `{id}` usado é o `call.id` devolvido pelo click2call (`calls.threecplusCallId`). **Não confirmado**: desligar com esse id deu 404 numa ligação não atendida, e a qualificação nunca foi testada com ligação atendida. Por isso, se a 3C Plus recusar a qualificação, o CRM salva a qualificação mesmo assim e desloga o agente para destravar o pós-atendimento. Ligação manual não atendida não deixou o agente em pós-atendimento.
- A cada sincronização, agentes na campanha do CRM, em modo manual e sem ligação há `THREECPLUS_IDLE_LOGOUT_MINUTES` (15) são deslogados para liberar a única licença. Agentes em outras campanhas (discador) nunca são mexidos.
- Click-to-call: `POST /api/calls` → `POST https://app.3c.plus/api/v1/click2call` com `extension` = ramal do usuário e `phone` = `55DDDNÚMERO`. **O agente precisa estar logado numa campanha da 3C Plus e livre**, senão a 3C Plus responde 422 com uma mensagem genérica. Por isso o CRM consulta antes `GET /agents/online` e responde 400 dizendo se o ramal não está logado (e quem está) ou se está logado mas ocupado. Os códigos de `status` dos agentes não são documentados (só 0 = deslogado é certo); não dependa deles. O plano permite só 1 agente logado por vez (`max_agents_login: 1`).
- Não usamos webhook. `threecplus.sync.ts` roda a cada 2 min (`THREECPLUS_SYNC_MINUTES`) no backend: lê `GET /calls` das últimas 3 horas (`THREECPLUS_SYNC_LOOKBACK_HOURS`, até 744; aumentar uma vez importa ligações antigas), ignora tentativas do discador sem agente (não atendeu, caixa postal, falha) e importa as novas (`calls.externalId` = id da 3C Plus), inclusive as das campanhas do discador. Decidido em 01/12/2026: o webhook da 3C Plus só se configura no painel, não é assinado e se desliga sozinho após 50 falhas.
- Ligação → usuário: pelo ramal do agente (`GET /agents/status`) igual a `users.phoneExtension` (Admin > Usuários). Agente sem usuário com aquele ramal = ligação ignorada (aparece um aviso no log). Ligação → cliente: pelo telefone, comparando DDD + últimos 8 dígitos (`phoneMatchKey`, aceita com ou sem o nono dígito); se vários clientes têm o mesmo número, fica o mais recente. Um click-to-call do CRM é casado com o registro da 3C Plus pelo usuário + telefone em até 15 min; sem registro após 30 min vira "Falhou".
- Clicar em "Ligar" move a negociação de "Prospecção" para "Tentativa de conexão" assim que a 3C Plus (ou a API4Com) aceita a ligação (`callStartStageRule`, pedido do usuário em 01/12/2026). Ligação recusada não move. A negociação é a do card do pipeline, ou a mais recente do cliente.
- Qualificação → etapa da negociação em `call-qualification-rules.ts` (combinado com o usuário): Sem contato / Ligação caiu → Tentativa de conexão; Em negociação WhatsApp → Conexão estabelecida; Agendamento / Retorno → Reunião agendada; Venda feita por telefone → Reunião realizada. As demais só ficam registradas. A negociação só anda para a frente. **Depende dos nomes** das qualificações (lista "Padrão" da 3C Plus) e das etapas.
- Gravações da 3C Plus só abrem com o token, e ao contrário do resto da API exigem o cabeçalho `Authorization: Bearer <token>` (com `?api_token=` respondem 401). O frontend baixa por `GET /api/calls/:id/recording`, que repassa o áudio; o token nunca vai para o navegador.
- Erros da 3C Plus viram 502 (ou 400 no 422), nunca 401 (o frontend desloga em qualquer 401).
- O histórico de ligações é da empresa toda e aparece nos modais de editar cliente e de dados do cliente no pipeline.

### Ligações (API4Com, legado)
- Usada até 01/12/2026. Fluxo: `POST https://api.api4com.com/api/v1/calls` com `caller` = `extension` = ramal; a API4Com toca o ramal do vendedor e depois liga para o lead. Token único `API4COM_API_TOKEN` (sem "Bearer").
- Fim da chamada pelo webhook `channel-hangup` em `/api/calls/webhook?secret=<API4COM_WEBHOOK_SECRET>` (rota pública, identificada por `metadata.callId`, gateway `nexocrm`), registrado por `configureApi4comWebhook`. A rota continua no ar para as ligações antigas.
### Pipeline
- Etapas (por empresa, em ordem): Prospecção → Tentativa de conexão → Conexão estabelecida → Reunião agendada → No Show → Reunião realizada (funil de SDR, desde 27/09/2026).
- Em `backend/src/modules/reports/dashboard-insight-rules.ts`: `wonStageName = "Reunião realizada"` (base de receita, conversão, ticket médio, LTV e receita por mês) e `closedStageNames = ["Reunião realizada", "No Show"]` (fora de "Negociações Ativas" e dos alertas). **As regras dependem do nome das etapas**: renomear etapa exige ajustar esse arquivo.
- Empresas novas recebem as etapas de `backend/src/modules/admin/tenant-bootstrap.ts`.
- Escala do quadro (01/12/2026, com ~6.900 negociações em Prospecção): `GET /pipeline/board` devolve por coluna só as 50 negociações alteradas mais recentemente, com `dealCount` e `totalValue` da coluna inteira calculados no banco; o resto vem por `GET /pipeline/stages/:id/deals?offset=&limit=` (botão "Carregar mais", até 100 por vez). Índice `deals(stageId, updatedAt)`. Mover card é otimista no frontend (muda na hora e volta com aviso se o servidor recusar) e não recarrega o quadro. Não volte a carregar todas as negociações de uma vez: eram 3,5 MB e milhares de cards por movimento.
- Filtro por categoria no pipeline (`?category=` em `/pipeline/board` e `/pipeline/stages/:id/deals`; `__none__` = cliente sem categoria ou negociação sem cliente). A lista com contagens vem de `GET /pipeline/categories`. Os totais das colunas respeitam o filtro. Índice `clients(category)`. As categorias vêm do Google Meu Negócio pelo n8n; parte está em inglês ("restaurants", "hotels") e 72% dos clientes estão sem categoria.
- Edição de negociação (`PUT /pipeline/deals/:id`) aceita só título, valor, descrição, cliente (`null` desvincula) e data de fechamento. Mudança de etapa só pela rota `move`.

### Cadências
- Criar e editar é só para admin (`requireAdmin`). As cadências ativas aparecem para todos da empresa; qualquer usuário inscreve clientes.
- Cada etapa tem `delayDays` = dias **após a etapa anterior** (acumulado). A tela mostra "Dia N", com o dia da inscrição como Dia 1.
- Ao inscrever, todas as tarefas são criadas de uma vez, com vencimento às 09:00 (hora do servidor, que está em UTC) + dias acumulados. As tarefas pertencem a quem inscreveu.
- Um cliente só pode estar uma vez em cada cadência (`@@unique([cadenceId, clientId])`, a API responde 409). Uma cadência aceita vários clientes.
- Editar uma cadência vale só para inscrições futuras; tarefas já geradas não mudam. Etapas removidas deixam as tarefas com `cadenceStepId = null`.
- Ainda não existe: arquivar/excluir cadência, pausar/encerrar inscrição, e o status nunca vira "Concluída" sozinho.

### Tarefas e dashboard
- Tarefas avulsas são da empresa toda; tarefas de cadência só aparecem para quem inscreveu o cliente (`visibleTasksWhere` em `tasks.repository.ts`). Vale também para editar/concluir/excluir e para o KPI "Tarefas Pendentes".
- Bloco "Ações do dia" no dashboard: tarefas de cadência do usuário, não concluídas, com vencimento até o fim de hoje (inclui atrasadas), de inscrições ativas. Nenhum alerta é enviado fora do app.

### Pendências conhecidas
- A tela de Tarefas ainda usa uma lista de no máximo 100 clientes no cadastro (trocar por `ClientPicker`).
- Criar ou editar negociação não confere se o cliente é da mesma empresa.
- Textos "Receita Total", "Desempenho de Receita" e "Conversão de Vendas" ainda não refletem o funil de reuniões.

## Validar, commitar e publicar

- Validar: `cd backend && npx tsc --noEmit -p .` e `cd frontend && npx tsc --noEmit -p .`. Após mudar o `schema.prisma`, rode `npx prisma generate` no backend.
- Migração nova: crie a pasta em `backend/prisma/migrations/<timestamp>_<nome>/migration.sql`. Dá para conferir o SQL com `npx prisma migrate diff --from-schema-datamodel <schema antigo> --to-schema-datamodel prisma/schema.prisma --script`.
- **Sempre peça confirmação ao usuário antes de commit, deploy ou qualquer alteração de dados em produção.**
- Commits direto na `main`, com mensagem no formato `tipo: resumo` (feat, fix, chore…) e o trailer `Co-Authored-By` indicado pelo Claude Code. Não commite `.claude/` nem `CLAUDE.local.md`. O `frontend/tsconfig.tsbuildinfo` é versionado e muda sempre que o TypeScript roda.
- Se o git reclamar de identidade, use a dos commits anteriores só no commit: `git -c user.name="Timo" -c user.email="timo@Renatos-MacBook-Pro.local" commit …` (sem alterar a configuração global).
- Deploy: o servidor faz `git pull` e constrói as imagens Docker lá mesmo. Passo a passo em `CLAUDE.local.md`. Não use `scripts/deploy.sh`: ele derruba todos os containers, inclusive o Caddy.
- Armadilha do frontend: o volume `nexocrm_frontend-next-static` guarda `/app/.next/static`. Ele precisa ser removido a cada deploy do frontend, senão a imagem nova sobe com os arquivos antigos e as páginas quebram.
- Consultas em produção: envie um script Node por stdin para `docker exec -i nexocrm-backend node -` (o Prisma Client já está no container). Faça primeiro só leitura ou simulação e backup antes de apagar dados.
