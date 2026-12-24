# Trem de integração

Piloto independente no Mac. Mantém a fila e os serviços atuais. Só combine a virada nos dois quadros quando não houver fila, jobs em execução nem trem local em andamento. Não misture as duas versões no mesmo lote.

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
