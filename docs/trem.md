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

## Medidas de 24/12/2026

Registro local em BRT. Amostra do SQLite do Deck Runner até 19h30, só execuções encerradas com sucesso ou falha. Cada coluna tem sua própria mediana. Não some medianas. Os tempos do ExUnit usam apenas logs com resumo.

| Recorte | N | Espera | Execução | ExUnit |
| --- | ---: | ---: | ---: | ---: |
| Colmex, focados | 36 | 17min57s | 3min22s | 44s |
| Colmex, lint | 16 | 19min39s | 3min45s | — |
| Forrozin, integrais | 3 | 10min40s | 29min44s | 20min36s |
| Forrozin, outros | 10 | 1min36s | 3min56s | 13s |
| BeatGrid, histórico no Deck | 6 | 46s | 3min18s | 2min18s |

**Colmex.** O primeiro trem compilou em 27s no Mac. O log da suíte ainda crescia após 43min. No Deck, 64a02834a775 esperou 2min e ultrapassou 41min, com PostgreSQL em 3s e dependências em 5s. O primeiro lint 023e10a3e03d esperou 32s e falhou em 1min47s. O novo 43c9bc11b90c esperou 52s e passou em 2min23s, em outra árvore. O checkout parcial de envio excluía exatamente as 951 imagens ausentes no snapshot. Não há prova de que isso causou as falhas. A CLI recusa checkout parcial mesmo que o Git o mostre limpo.

Na repetição de df7835352, 13 pontas sobre 3ac7db6d8 reconstruíram a árvore a0098a8305fa em 0,8s. Controle frio até reprovar no lint em 9min23s, sendo 5s para dependências, 5min42s compilando, 18s de formato e 3min18s de lint. No piloto, a mesma reprovação veio em 1min44s a frio e 22s a quente, com montagem. Carga variável, uma observação por condição. Os mesmos quatro achados apareceram com 72 verificações do Credo em 95 arquivos (6,6s) e em 3.655 (149,2s) na comparação isolada. Nenhum desses vermelhos executou o gate inteiro.

Em uma sondagem separada, criar e migrar o banco levou 11s e 40s. Sete testes selecionados levaram 19s de parede, 6,3s no ExUnit e houve duas falhas. A varredura por versões de prompt levou 3,52s isolada e atingiu o timeout de 60s no trem original. A publicação interrompida levou 1,49s e a compra interrompida 0,90s. Sem trace integral não há ranking da suíte toda.

**Forrozin.** Três pontas agregadas reproduziram a árvore 4bebdf18620f de 852abd3b0 em 0,19s. Na execução real 41e67e9e8f38, espera de 3s, total de 20min41s, ExUnit de 13min04s, PostgreSQL de 2s e dependências de 6s. Houve 11 falhas em 19.134 testes. O reenvio f7d2ef80d6db esperou 13min51s. O restante do tempo inclui preparação, compilação e encerramento sem separação confiável nos logs.

**BeatGrid.** Mediana de 11min40s nas 12 execuções verdes recentes do Actions. Em [51678329100](https://github.com/sallaumen/beatgrid/actions/runs/51678329100), JS + WebKit levou 11min17s de 11min21s, contra 3min19s para lint e testes Elixir. Priorize medir o navegador.

### Escolha

| Desenho | Custo ou limite | Decisão |
| --- | --- | --- |
| Duplicar Mac e Deck e aceitar o primeiro | 2 suítes por lote, ambas acima de 41min no Colmex | Exige equivalência de árvore e desperdiça a outra execução |
| Particionar entre máquinas | Hipótese otimista de 10min18s para 20min36s de ExUnit no Forrozin, antes de fila e preparo | Adiar até provar cobertura agregada, isolamento e distribuição de tempos. Uma fila de 13min51s já consome o ganho |
| Antecipar erros e fazer um gate por árvore no Mac | 9min23s para 1min44s na primeira reprovação a frio, um gate completo para aprovar | Piloto escolhido. O custo adicional do Credo em lotes verdes e o tempo até entrega ainda precisam ser medidos |
| Bisseção de falhas | Até 4 sondagens para 13 vagões sob hipótese de um culpado determinístico | Investigue primeiro os arquivos apontados. Interações entre branches e falhas intermitentes invalidam a hipótese |

Próximo experimento após esvaziar a fila: acompanhar três lotes verdes por projeto, do primeiro PRONTO ao SHA remoto, com tempo por etapa, tamanho, espera, falhas e repetições. Não extrapolar o ganho de uma reprovação para produção.
