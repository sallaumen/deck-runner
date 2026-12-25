# Trem de integração

A aba **Trens** no topo da estação reúne os envios cujo rótulo começa com “Trem 3”, “Trem 2+3” ou equivalente. Selecione o trem e toque na execução para abrir o log. A lista inclui ativos e histórico recente. Cada combinação de commit e árvore é uma versão distinta. As contagens são da última versão enviada. Um rótulo, mesmo com testes aprovados, não substitui o recibo do gate.

Avise os integradores nos quadros antes da mudança. Finalize cada lote em curso pelo fluxo que o iniciou. Use a V2 para o próximo lote completo. Não misture as duas versões no mesmo lote.

Requer Python 3.11+, Git com `merge-tree --write-tree`, acesso a origin, gh para PRs e Actions, e o ambiente local de cada projeto. Use `./trem.py` ou instale uma cópia como `~/.local/bin/trem`. Os projetos ficam em `~/projects` e os quadros em `~/.local/share/frentes-24dez`. Para outro checkout use `trem colmex --repo CAMINHO status`.

## Uso

1. Na worktree da frente, compile e teste o assunto em ambiente limpo. Faça commit e push. Rode `trem colmex pronto frente '[revisar] cobrança' --registrar`. Use `--dep nome-da-branch` por dependência. Identifique com `[revisar]` tudo que publica, compra, cobra, repete gastos ou perde dados. Siga para o próximo item.
2. O integrador roda `trem colmex partir --quadro` (montar e testar) ou separa em `montar --quadro` e `testar`. Vale também para forrozin. Para BeatGrid use `trem beatgrid montar --quadro`, depois `publicar` e `testar` até o Actions terminar. Pendente não é verde.
3. Veja `trem status` e `trem colmex status` ou `status --json`. A inscrição segue `HH:MM | frente | branch@SHA40 | PRONTO | risco | dep1,dep2` com `-` para nenhuma dependência. Linhas antigas sem SHA não embarcam. Cadastre de novo só o que ficou pendente.
4. Confira o diff final e as migrações. Para cada caso crítico registre a revisão independente real com `trem colmex revisar BRANCH HEAD40 REVISOR EVIDÊNCIA`. É uma declaração local, sem autenticação do revisor. Na montagem manual com `branch@SHA40` todos exigem revisão. Não use montagem manual para contornar o quadro.
5. No Mac, `trem colmex publicar` abre PR após o verde. Para entregar use apenas `trem colmex entregar HEAD40`. O push exige a base remota exata e só avança para um descendente testado. Respeite proteções do repositório. Confira o SHA remoto e faça uma verificação de leitura após o deploy. Se algo falhar, retenha a próxima entrega e prepare um revert pelo mesmo fluxo.

## Quando algo dá errado

- Use `trem colmex diagnosticar HEAD40` para repetir a etapa vermelha mantendo o resultado original. Verde na repetição indica possível instabilidade. Investigue e corrija antes de remontar. Arquivos em comum apontam suspeitos, sem atribuir culpa.
- Corrija e registre novo SHA ou anote `HH:MM | frente | branch@SHA40 | RETIRADO | motivo | -` e reveja os dependentes. `BLOQUEADO` também retira. Um commit retirado ainda presente no histórico de outra branch bloqueia a montagem pelo quadro. Só registre `ENTREGUE` após confirmar a entrega.
- Mudou a base, o código ou a ferramenta? Remonte. Um trem vermelho não vira verde por repetição. Um processo interrompido pode continuar com `testar`. `limpar` remove só a worktree encerrada e limpa do trem atual. Preserve logs locais e acompanhe o espaço dos bancos e caches.
- Mantenha lotes pequenos por risco e dependência. Não espere todas as frentes. Para cada lote mais de uma frente pode trabalhar, mas apenas um integrador por projeto altera o recibo. O lock da ferramenta não limita outras sessões no Mac.

## O que é verificado

Os merges conservam os pais e criam uma referência privada. Um conflito exige correção na origem. O integrador confere novamente quadro, branches, base, versão e árvore. O recibo verde vale 24 horas para o mesmo plano e head. A entrega é explícita e revalida o remoto. Nada é instalado no executor do Deck.

- Mac, um trem por vez. Mix recebe ambiente recriado com HOME, PATH, LANG e opções controladas de teste e cache. Dois schedulers por VM. Dependências e build são reaproveitados por projeto, manifesto, lock, versões declaradas e PATH. Cada checkout tem banco de teste próprio pela configuração dos projetos.
- O Credo antecipado cobre arquivos Elixir alterados em lib e test. Em caso de erro, o restante fica pendente. Para verde sempre se exige compilação sem warnings, lint completo (inclui formato), banco e suíte integral. Colmex usa `mix test`. Forrozin exige ainda JS, Dialyzer e `mix coveralls --warnings-as-errors` com total de pelo menos 84%. Auditoria indisponível detectada bloqueia o trem.
- BeatGrid usa exclusivamente os workflows existentes do PR. Confere head, base, pais e árvore do merge do GitHub, tentativa, quatro jobs de CI e workflow macOS quando aplicável. Não habilita Actions.
- O painel do Deck é informativo. Um snapshot divergente ou um teste focado não fornecem recibo. Replays locais usam `--replay partir nome@SHA40 ... --base SHA40` e nunca publicam nem entregam. Logs e recibos ficam em `~/.local/state/deck-runner/trains` ou sob XDG_STATE_HOME.

## Como medir o piloto

Compare os recibos de duas repetições do mesmo lote e da mesma árvore, primeiro sem cache e depois com dependências já compiladas. Use outro XDG_STATE_HOME para um teste frio independente. Para o caso quente use um novo lote no mesmo diretório de estado. Repetir o mesmo plano devolve seu recibo e não mede a execução. Registre o tempo do primeiro PRONTO ao push, tempo de espera, falhas, repetições e custo por etapa. Separe tempo até a primeira falha de tempo até a entrega.

No piloto de 13 branches, a referência fria reprovou com quatro apontamentos em 9min23s. Na versão instalada a mesma árvore reprovou nos mesmos quatro pontos em 2min45s com cache frio e 18s com dependências compiladas. A carga do Mac variou entre execuções. Não há medida de aceleração de um lote verde. O piloto não executou a suíte após a reprovação.

Para mudar de estratégia, compare o ganho potencial com o custo adicional. Dividir 20min36s de testes perfeitamente economizaria no máximo 10min18s com dois executores iguais. Uma espera de 13min51s pode consumir esse ganho. Antes de particionar, prove a união dos testes e da cobertura. Duplicar toda a suíte disputa recursos. Uma bisseção de 13 branches precisa de até quatro sondagens com um único culpado determinístico, hipótese que falha se dois vagões só quebram juntos.

## Publicar a interface

No Deck, a partir de um checkout separado, use `python3 scripts/install-deck.py --panel-only` para atualizar arquivos estáticos compatíveis com o servidor instalado. Não pausa, reinicia ou retoma o executor. Recarregue painéis já abertos. Uma instalação completa tem limite de dois minutos para drenar jobs antes de desistir e restaurar uma fila anteriormente ativa. Execute atualizações completas em sessão persistente no Deck.

No Mac, `python3 scripts/install-train-feed.py` instala um agente opcional de leitura após conferir que a CLI é da mesma versão. A cada 30 segundos, envia pelo SSH já configurado um resumo de inscrições e recibos V2. O painel lê um array JSON em `/assets/train-receipts.js` como dados, sem executar o arquivo. O resumo traz nomes de branches, SHAs, revisões pendentes, etapas, tempos e o primeiro arquivo afetado em caso de erro. Não envia logs, textos do quadro, tokens ou evidências de revisão. Após 90 segundos sem atualização, o recibo fica sem confirmação. Só a CLI confere o remoto para entregar.

Para desativar a sincronização, descarregue apenas o agente `io.github.deck-runner.train-feed` com launchctl e retire seu plist de ~/Library/LaunchAgents. O histórico da fila continua disponível sem a sincronização.

## Concorrência das frentes no Mac

Para testes focados de Colmex e Forrozin prefira o Deck. O worker Docker continua puxando trabalhos conforme a capacidade. Para uma prova nativa use `frente --test mix test caminho` ou `frente -- node --test arquivo`. Consulte `frente status` ou `frente status --json`. Não envolva o próprio `trem` nem outro `frente` no comando. A fila vale para processos de primeiro plano. Um daemon que fecha os descritores herdados pode sair da contagem.

- O lançador explícito limpa o ambiente, define dois schedulers por padrão e repassa a saída e o código do comando. `--test` também define MIX_ENV=test. A ordem é de chegada entre worktrees livres. Subdiretórios de uma mesma worktree compartilham a vaga.
- O teto de novas admissões vai de uma a três. É uma heurística. A partir de um núcleo de carga média por CPU ou com menos de 35% livres o teto cai para dois. Docker ocupado reduz mais uma vaga, com piso de uma. Carga dupla, menos de 20% livres ou leitura indisponível limitam a uma. O valor positivo de `guarda.max` também limita o teto. A queda do teto deixa trabalhos ativos terminarem.
- Processos BEAM externos detectados nas worktrees contam mesmo ociosos. Após 30 s eles deixam de bloquear a primeira vaga gerenciada, pois podem ser servidores. A fila não controla comandos externos nem envia sinais. O guarda legado pode continuar intervindo em processos das worktrees.
- O trem conserva a exclusão entre integradores locais e reserva uma vaga para todo o gate e para diagnósticos. BeatGrid continua no Actions.

### Instalação opcional (Homebrew no Apple Silicon)

Espere os trens locais em curso terminarem antes de atualizar o código de `trem`, pois a versão faz parte do recibo. Copie `mac_lanes.py` para `~/.local/lib/deck-runner-lanes/`, faça um link dele em `~/.local/bin/mac_lanes.py` ao lado do executável `trem` atualizado e instale `mac/lanes/frente` em `~/.local/bin/`. Os dois scripts `forrozin-local-*` substituem os auxiliares homônimos em `~/.local/share/frentes-24dez/bin` quando já houver o diretório de locks.

Para adesão automática instale `mac/lanes/mix` em `~/.local/lib/deck-runner-lanes/bin/` e carregue `mac/lanes/login.zsh` no fim do login zsh. Só shells iniciados nas worktrees listadas recebem esse PATH. O interceptador preserva o ambiente do chamador, portanto continue usando `env -i HOME="$HOME" PATH="$PATH" LANG=en_US.UTF-8 mix ...`. Ele retira a si mesmo do PATH antes de executar o Mix real. Shells já abertos, caminhos absolutos, servidores e comandos fora de TASKS podem ficar de fora. Para reverter, retire a linha de login, restaure os auxiliares e retire o link ao lado de trem após o gate. As vagas expiram pelo fechamento do descritor do processo.
