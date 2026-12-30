# Operação e recuperação

## O que inicia sozinho

| Camada | Supervisor | Verificação |
|---|---|---|
| Acesso SSH ao Deck | systemd do sistema | `systemctl is-enabled sshd` |
| Executor desde o boot | systemd do usuário e linger | `systemctl --user is-enabled deck-runner` e `loginctl show-user "$USER" -p Linger` |
| Túnel ao entrar no Mac | LaunchAgent `io.github.deck-runner.tunnel` | `~/.local/bin/deck-runner doctor --station` |

## Diagnóstico em ordem

Para enviar um teste, rode `deck-runner preflight --repo CAMINHO` na frente afetada. Para investigar a instalação inteira, use `doctor --repo CAMINHO`. Fora de um projeto, `doctor --station` verifica SSH, executor e túnel do painel. O destino SSH vem de `~/.config/deck-runner/host`; `DECK_RUNNER_HOST` seleciona um destino avulso.

O diagnóstico usa `/api/status?view=station` pelo túnel. A consulta SSH do diagnóstico, do cadastro de projetos e da preparação de envios pede a mesma visão com `DECK_RUNNER_STATION_ONLY=1`. Ela preserva os dados da estação e omite `jobs`. Executores antigos podem devolver também o histórico. O painel continua recebendo a lista de tarefas em `/api/status` e pode negociar gzip com `Accept-Encoding: gzip`. A recuperação de pedidos perdidos usa o histórico completo.

### Decisão da frente antes do envio

`deck-runner preflight --repo CAMINHO` imprime um objeto JSON e sai com 0 quando o projeto pode tentar enviar um snapshot, ou 2 quando a consulta identifica um bloqueio. O comando consulta a estação por SSH sem criar uma tarefa. A saída de outra conversa, o conteúdo do `config.toml` e o painel podem descrever ambientes diferentes. Faça a consulta na sessão e no checkout que vão executar `submit`.

| Campo `code` | Como prosseguir |
|---|---|
| `ready` | Envie o teste. `queue_note` pode indicar pausa, memória ou vagas. Guarde o ID e aguarde o término. |
| `session_socket_denied` | O processo recebeu uma negativa ao abrir o socket. Confira o perfil efetivo da sessão. Uma frente com acesso autorizado ao mesmo checkout pode verificar o caminho e o estado do Git, executar o próprio preflight e enviar por SSH. |
| `ssh_dns`, `ssh_connection`, `ssh_timeout` | Confira o destino, a resolução do nome e a disponibilidade do Deck na rede. O cliente já tentou quatro vezes. Com um ID já recebido, retome `wait ID`. |
| `ssh_auth`, `ssh_host_key` | Confira a identidade do usuário e a chave disponível no Mac. Se a chave da estação mudou, compare a impressão digital no Deck antes de atualizar a confiança. |
| `git_checkout`, `project_registration` | Confira o caminho real da frente e as [regras de cadastro](projects.md#perfis). Um envio da pasta principal pode conter código diferente. |
| `executor_offline`, `disk_limit` | Consulte o serviço ou o espaço no Deck de acordo com o erro. Repita o preflight após a recuperação. |
| `ssh_error`, `client_error`, `station_response` | Leia `detail` e execute `doctor --repo CAMINHO` no mesmo ambiente para obter o diagnóstico da estação e do túnel. |

Após receber o ID, retome com `wait ID --summary`. O resultado fica no Deck até a próxima consulta.

### Quando a rede falha

Todo comando que fala com o Deck repete sozinho até três vezes quando a falha é de rede (`ssh_dns`, `ssh_connection`, `ssh_timeout`). As esperas crescem (cerca de 3, 6 e 12 segundos) e variam em até 50%, para que várias frentes não voltem juntas. Cada aviso sai em stderr. Chave recusada, projeto não cadastrado, disco cheio e as demais recusas do executor aparecem na primeira tentativa.

| Situação | O que o cliente faz |
|---|---|
| A conexão cai antes ou durante o upload | O executor descarta o pacote incompleto. O cliente confere que a tarefa não existe e envia de novo o mesmo snapshot. |
| O Deck aceita e a resposta se perde | O cliente encontra a tarefa pelo número do pedido (`request_id`) e devolve o ID dela, sem novo upload. |
| A resposta de `job`, `wait`, `logs` ou `status` se perde | O cliente consulta de novo. O teste não roda outra vez. |
| O envio esgota as tentativas | A mensagem diz se a tarefa existe. Sem confirmação, ela traz `deck-runner wait PEDIDO --summary`, com o número do pedido no lugar do ID. |

`job`, `wait`, `logs` e `cancel` aceitam o número do pedido. A busca cobre as tarefas ativas e as 100 últimas concluídas. Se o Deck não conhecer o pedido, envie o teste de novo.

Um envio morto no meio deixa sua cópia `deck-snapshot-*` na pasta temporária do Mac. O envio seguinte só a apaga quando o processo dono terminou e uma branch ou tag do projeto original ainda guarda todos os arquivos dela. As demais ficam, inclusive as que têm edições não salvas, as incompletas e as de clientes antigos. Confira o conteúdo antes de apagá-las à mão.

O executor reconhece um pedido repetido dentro de 24 horas e devolve a primeira tarefa. Um executor anterior a essa regra guarda o número, mas não o confere. Nesse caso, o cliente procura a tarefa antes de reenviar e cancela a cópia mais nova se o primeiro envio terminar atrasado.

Cada tentativa tem limite de 60 segundos. O log completo (`--tail 0`) tem 300. O envio tem 90 mais um segundo a cada 200 KB. A trava `~/.config/deck-runner/upload.lock` permite um envio de cada vez no Mac. Quem espera recebe um aviso. Cada tentativa de enviar um snapshot abre uma conexão SSH própria para que os dados do pacote não fiquem à frente das consultas ao painel na mesma conexão TCP. As consultas ainda podem usar o túnel na primeira tentativa e abrem uma conexão própria nas seguintes. Se o nome `.local` não resolver, a nova tentativa usa o último IPv4 conhecido, guardado em `~/.config/deck-runner/address`, e continua conferindo a chave do Deck.

No macOS, o primeiro envio para um nome `.local` com resposta IPv4 usa `ssh -4` para evitar a espera por uma resposta IPv6 ausente. A consulta usa o nome configurado. Uma falha de resolução IPv4 mantém a seleção automática do SSH. As novas tentativas também dispensam a preferência. A verificação de chave permanece obrigatória.

**Quando Claude e GPT divergem.** Compare o preflight no mesmo checkout em cada sessão. Uma negativa ao abrir o socket em uma delas e `ready` na outra isolam o problema no caminho da primeira. Com o Codex CLI instalado no Mac, `codex -C /caminho/da/frente` abre uma sessão local nessa pasta. Confirme `git rev-parse HEAD` e `git status --short` antes do envio. Registre a árvore que o Deck aceitou.

**Quando a frente precisa abrir Phoenix no Mac.** Faça as sondagens na sessão que vai iniciar o servidor e apenas para os serviços que o projeto usa.

- Para testar a porta local, rode `elixir -e '{:ok, s} = :gen_tcp.listen(0, ip: {127, 0, 0, 1}); :gen_tcp.close(s)'`. A porta é efêmera. Uma falha `:eperm` encerra o comando com erro antes de iniciar Phoenix.
- Para um projeto que usa Docker, `docker version --format '{{.Server.Version}}'` exige resposta do daemon. Uma negativa no socket identifica uma falha de acesso ao Docker naquela sessão.
- Para PostgreSQL, faça uma consulta `SELECT 1` com o banco, a porta e a identidade do ambiente de teste do projeto. Registre o resultado sem incluir credenciais.

Se a validação local estiver bloqueada, um `preflight` bem-sucedido ainda permite enviar os testes Linux compatíveis ao Deck. Para concluir a verificação visual, abra a rota em um navegador no ambiente autorizado com o mesmo código e confirme a conexão do LiveView quando aplicável.

### O painel está ativo e uma frente falha ao enviar

**Executor ativo** indica que o Deck verificou a fila nos últimos 15 segundos. Uma fila pausada ou com pouca memória ainda pode receber tarefas.

| Sintoma | Onde verificar |
|---|---|
| SSH falha | Teste `ssh -o BatchMode=yes deck@steamdeck.local true` na sessão de envio. Confira o código do preflight acima. |
| Serviço indisponível | No Deck, leia `journalctl --user -u deck-runner.service -n 60`. |
| SSH funciona e o painel do Mac falha | O envio pode seguir por SSH. Para recuperar o painel, consulte `~/Library/Logs/deck-runner/tunnel.log` e `lsof -nP -iTCP:4040 -sTCP:LISTEN`. O LaunchAgent aceita `launchctl kickstart -k "gui/$(id -u)/io.github.deck-runner.tunnel"`. |
| Painel do Plasma não abre | Confira `flatpak info com.google.Chrome` e `systemctl --user status deck-runner-display`. Para reiniciar a janela, use `systemctl --user restart deck-runner-display`. |

## Usar o Deck sem teclado

No Plasma, abra **Deck Runner** pelo menu de aplicativos. A janela abre sob demanda. Use o direcional para mover o foco e **A** para selecionar. **Fechar painel** volta direto à área de trabalho. **B** ou **Esc** na tela principal pede confirmação. As tarefas continuam em segundo plano e você pode reabrir o painel pelo mesmo atalho.

Selecione uma tarefa para ler o log. A saída acompanha as novas linhas até você rolar para cima. **Ir ao fim** retoma o acompanhamento. O cronômetro congela durante a desconexão e recupera o tempo registrado quando o painel reconecta.

## Comparar o uso por projeto

**Envios de testes** conta cada tarefa na hora em que entrou na fila. **Tempo de execução** soma o tempo de ocupação das vagas, incluindo a preparação. Duas tarefas simultâneas de dez minutos somam vinte minutos. Os gráficos permitem filtrar o projeto e consultar as últimas 6 ou 24 horas. A fita de 12 semanas mostra envios por dia UTC de todos os projetos; dias anteriores ao primeiro recibo armazenado aparecem como históricos desconhecidos. A fonte é `GET /api/weekly`, não a lista recente ou uma extrapolação.

## Retomar a transmissão no Mac

No Mac, emparelhe o Steam Link com o Deck e deixe sua janela aberta. Para retomar a transmissão após um reinício do Deck, instale o auxiliar opcional com `python3 mac/install-link.py` usando as ferramentas de linha de comando do Xcode. Se necessário, passe `--host-name "Nome no Steam Link"`.

Autorize `~/Applications/Deck Link.app` em **Privacidade e Segurança → Acessibilidade**. Uma nova compilação pode precisar de autorização novamente. O auxiliar espera o Steam Remote Play ficar disponível na porta TCP 27036. A fila segue funcionando mesmo durante uma interrupção do vídeo.

Para saber se o Steam Link está fechado, aberto ou transmitindo, execute `deck-runner video-status` no Mac. O diagnóstico também mostra o serviço de retomada, a autorização de Acessibilidade e a disponibilidade do Steam Remote Play. Use `deck-runner doctor` para verificar o executor enquanto o Steam inicia. Para consultar o histórico da retomada, leia `~/Library/Logs/deck-runner/steam-link.log`. Para desativá-la, descarregue o serviço e remova seu arquivo de inicialização:

```sh
launchctl bootout "gui/$(id -u)/io.github.deck-runner.steam-link"
mv ~/Library/LaunchAgents/io.github.deck-runner.steam-link.plist ~/Documents/
```

## Ajustar as vagas

No Deck ou nos controles do Mac, abra **Ocupação do Deck → Ajustar vagas** e aplique o total e o limite por projeto. Os valores persistem entre reinícios e passam a valer na próxima admissão. As tarefas em execução terminam normalmente. Consulte os limites atuais em `deck-runner status`.

## Armazenamento dos testes

Abra **Testes no disco** para consultar o uso por projeto e a margem para novos envios. A medição cobre worktrees, caches, repositórios e arquivos das tarefas. Imagens do Podman e jogos ficam fora do total.

**Limpar cópias** calcula o espaço recuperável. **Confirmar limpeza** remove apenas worktrees de tarefas encerradas que continuam elegíveis. Logs, caches e histórico têm retenção própria.

## Limites e retenção

| Recurso | Limite |
|---|---|
| Concorrência | De 1 a 32 no total. O limite por projeto pode ir até o total. Padrão inicial de 5 e 3. |
| RAM | 1,25 / 2,5 / 5 GiB por tarefa. Até 14 GiB para o conjunto, independentemente das vagas. Com [prioridade de jogo](steam-home.md#dar-prioridade-ao-jogo) ativa durante uma partida, o teto para novas admissões cai para metade da RAM física. O grupo inclui 512 MiB adicionais para os containers. Se o teto do cgroup não puder ser medido, a fila usa 7,5 GiB. A cada admissão, desconta reservas pendentes, respeita o espaço livre nos cgroups e planeja 1,5 GiB de folga para o sistema. |
| CPU | Até 3 CPUs lógicas por tarefa e 7 para o conjunto. O cgroup tem peso 50 (abaixo do padrão 100), permitindo que o kernel ceda CPU a outros grupos concorrentes; o teto deixa uma CPU lógica fora da quota de testes no Deck. O JSON de status informa a quota efetiva quando o kernel a expõe. **CPU em uso**, no painel e em `deck-runner status`, é a parcela ocupada de todos os núcleos do Deck entre duas leituras, incluindo o que roda fora dos testes |
| Disco | Reserva de 10 GiB. Abaixo de 15 GiB, novos envios são recusados e a fila aguarda espaço. A 12 GiB, envios e execuções em andamento são interrompidos para dar margem ao sistema |
| Retenção | Worktrees por 24 horas, logs e referências das tarefas por 7 dias. O histórico de resultados continua em SQLite |

O painel informa quantos MiB cabem agora e o pedido da menor tarefa elegível. Em `deck-runner status --json`, consulte `scheduler.admission_mib`, `waiting_mib`, `pending_mib` (crescimento ainda possível) e `host_discount_mib`. Fora de jogos, com histórico confiável, sensores disponíveis e baixa pressão de CPU e RAM, a [admissão adaptativa](architecture.md) pode liberar até 1.024 MiB das reservas das tarefas ativas. Se todas atingirem os tetos ao mesmo tempo, a folga projetada pode cair a 512 MiB. Os limites dos containers e do grupo continuam valendo integralmente.

A próxima tarefa de um projeto pode aguardar enquanto outro projeto com trabalho menor avança. Cada execução Mix usa um cache separado por projeto, imagem, lockfile e vaga. Uma tarefa aceita segue no Deck se o túnel fechar. Uma execução interrompida por reinício recebe o estado *interrompido*.

## Atualize e preserve a fila

No clone do Deck, atualize o código e rode `python3 scripts/install-deck.py`. Ele pausa novas admissões, espera as tarefas ativas, instala os arquivos, verifica o serviço e restaura o estado anterior da pausa. O banco e os trabalhos ficam em `~/.local/share/deck-runner`, fora da pasta de código `app/`. Para salvar a fila com o SQLite em uso, prefira a operação de backup do próprio SQLite. Copiar apenas o arquivo principal pode omitir alterações do WAL.

Em seguida, atualize o clone e repita o instalador do Mac. Para uma migração de porta, configure no Deck `DECK_RUNNER_LEGACY_PORT=8767` em `~/.config/deck-runner/service.env` antes da atualização e passe `--legacy-port 8767` no instalador do Mac. URLs antigas de leitura conservam o caminho e são redirecionadas à porta 4040.

Para fechar só o painel pelo terminal do Deck, use `systemctl --user start deck-runner-close-display.service`. Para desativar também o executor no boot, pause e aguarde as tarefas terminarem antes de usar `systemctl --user disable --now deck-runner`. Para encerrar o túnel no Mac, rode `launchctl bootout "gui/$(id -u)/io.github.deck-runner.tunnel"` e mova seu plist para fora de `~/Library/LaunchAgents`.

## Monitorar a estação com a tela apagada

Um monitor no Mac pode ler `GET /api/telemetry` pelo túnel existente. O campo `schema` vale `deck-runner.telemetry.v1`. O JSON traz a utilização agregada da CPU, uso e memória reportados pela GPU AMD, RAM disponível e total, espaço livre e total do volume da fila e as reservas de admissão do executor. O objeto `runner` informa se o executor responde, se a fila está pausada, vagas e quantidades em execução e em espera. A rota é de leitura, tem tamanho independente do histórico e funciona com o Steam fechado.

`battery.percent` vai de 0 a 100. `status` pode ser `charging`, `discharging`, `full`, `idle` ou `unknown`. `external_power` informa separadamente se há alimentação externa. Um Deck pode estar na tomada com a carga em espera. Quando o hardware fornece medidas compatíveis, `minutes` estima o tempo até carregar ou descarregar pelo consumo atual. Sensores indisponíveis retornam `null`. Quantidades de memória e disco estão em bytes.

```sh
curl --max-time 3 -fsS http://127.0.0.1:4040/api/telemetry
```

Se o Deck suspender ou perder a rede, o cliente deve marcar a leitura como indisponível até receber uma nova resposta. Apagar apenas a tela permite continuar acompanhando as métricas.


### Contrato de métricas para o painel

Os endpoints `GET /api/status` e `GET /api/telemetry` incluem `gpu_percent` (0–100), `gpu_vram_used`, `gpu_vram_total`, `gpu_gtt_used` e `gpu_gtt_total` (bytes). São leituras do dispositivo AMD primário em `/sys/class/drm/card*/device`, não estimativas derivadas da CPU. Leituras indisponíveis ou inválidas são `null`, nunca zero. VRAM e GTT são categorias do driver (memória compartilhada no Deck); não some esses totais à RAM física.

O endpoint `GET /api/activity?hours=6` ou `?hours=24` mantém as séries por projeto e acrescenta `queue`, com 24 valores em cada série:

| Campo | Significado por intervalo |
|---|---|
| `arrivals` | Tarefas recebidas |
| `started` | Tarefas promovidas para execução |
| `finished` | Tarefas encerradas, inclusive canceladas antes do início |
| `queued`, `running` | Quantidade imediatamente antes do final do intervalo |
| `queued_peak`, `running_peak` | Pico simultâneo dentro do intervalo |

Os limites de tempo são `start`, `end` (Unix seconds) e `bucket_seconds` (900 ou 3600). A série inclui toda a fila da estação, não apenas os últimos 100 resultados nem apenas projetos ainda cadastrados. As transições simultâneas são agrupadas, evitando picos fictícios. Acompanhe a fila instantânea com `/api/telemetry` (contagens em `runner`) ou `/api/status`, e o histórico com `/api/activity`.

### Identidade local da estação

As cores derivadas dos cadastros continuam iguais nos pacotes, vagas e gráficos. Para escolher o ícone pixel art de um projeto no Deck, crie `~/.local/share/deck-runner/appearance.json` (fora de `app/` e do Git):

```json
{
  "projeto-exemplo": {"icon": "cargo"}
}
```

Ícones disponíveis: `robot`, `dice`, `audio`, `cargo`, `music`, `hive`, `terminal`, `orbit`, `layers`, `grid`. A próxima leitura do painel aplica a alteração sem reiniciar o serviço. Arquivo ausente ou inválido e ícones desconhecidos retornam ao ícone determinístico; apenas os ícones válidos dos projetos cadastrados são servidos. Não inclua dados pessoais no repositório público.
