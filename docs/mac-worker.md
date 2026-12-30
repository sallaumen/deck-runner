# Executar testes no Mac

O Deck recebe o snapshot e devolve o resultado pelo ID original. Uma única vaga auxiliar no Docker do Mac pode executar um teste escolhido pelo usuário. O Mac inicia a conexão SSH. A seleção manual é o padrão. A prioridade opcional de jogos pode reservar automaticamente uma tarefa compatível quando o Steam informa um jogo aberto. Não há descoberta de rede ou servidor de entrada no Mac.

## Ajudar a fila automaticamente

No Mac, rode `~/.local/bin/deck-runner-mac auto` para ativar a busca de tarefas em segundo plano. A preferência persiste após reiniciar o auxiliar. O botão **Mac** mostra **Auto** quando o auxiliar está disponível. Use `~/.local/bin/deck-runner-mac manual` para desligar a busca. A prioridade de jogos é independente. Use `pause` para suspender todas as novas admissões no Mac e `resume` para voltar.

Quando há duas ou mais tarefas em espera, cada consulta do Mac livre pode reservar a primeira tarefa compatível. Com uma só, o Deck tem dez segundos de preferência. A escolha respeita a ordem de cada projeto, as reservas manuais, as pausas, o espaço e as imagens autorizadas. Os [gates Mix adicionais](projects.md#gates-adicionais-no-perfil-mix) permanecem no Deck; o auxiliar não recebe esses comandos mesmo quando há uma reserva manual. A preparação não ocupa vaga local. Se o Mac recusar, a tarefa continua na fila do Deck e não volta a ser oferecida automaticamente. Um projeto com uma tarefa grande demais na frente não bloqueia outros projetos.

O Mac busca o snapshot em blocos de até 1,5 MiB e pode repetir uma leitura interrompida no mesmo deslocamento. A execução mantém o ID original no Deck. A entrega do resultado inclui falhas de testes. O log indica os segundos gastos com o PostgreSQL e com `mix deps.get`. O diretório `/work` e a partição de teste ficam estáveis dentro da vaga para o Mix reutilizar o código compilado. Cada tarefa recebe uma árvore e um banco novos.

## Enquanto você joga

Ative [Dar prioridade ao jogo](steam-home.md#dar-prioridade-ao-jogo) no Deck. Só os projetos explicitamente aprovados na instalação do auxiliar e com imagem reconhecida podem participar. Cada tarefa tem no máximo uma tentativa automática. O sistema respeita a primeira tarefa em espera por projeto, a pausa, o espaço livre e o orçamento de RAM. A transação de reserva ocorre antes da admissão local, inclusive durante bloqueios locais de CPU.

Uma recusa, o fim do jogo, a ausência de contato antes da transferência ou uma reserva desfeita libera a tarefa para o Deck. Depois de começar a transferência, o preparo pode usar o restante da reserva original de dois minutos mesmo se uma consulta ao Docker demorar mais de 15 segundos. Depois da autorização de início, a tarefa fica no Mac até o resultado ou a interrupção confirmada pelas regras de recuperação. Trabalhos iniciados no Deck não migram no meio da execução.

O auxiliar mede o Docker em segundo plano para manter contato por SSH durante consultas lentas. Uma falha de medição é distinguida da indisponibilidade do motor por uma consulta de versão. Para o widget local, o auxiliar grava `health.json` em seu diretório privado com horário, estado, memória estimada, contagem de projetos e situação do vínculo. O arquivo `recheck` antecipa a leitura. Nenhum desses arquivos inclui dados da tarefa.

### Avisos locais de tarefas

Após o sucesso de `docker start`, o auxiliar atualiza atomicamente `~/.local/state/deck-runner/worker/recent-starts.json`. O arquivo privado contém os últimos 32 inícios, em ordem de registro. Cada entrada tem apenas `job` (ID hexadecimal de 12 caracteres), `project` (nome cadastrado) e `started` (segundos Unix no Mac). O widget pode ler esse histórico sem consultar o Deck, acessar o Docker ou perder tarefas curtas entre leituras. O nome do projeto pode ficar visível em uma notificação.

Reservas, recusas e reconexões a uma execução existente não geram novos avisos. Uma falha na gravação pode omitir um aviso, mas o auxiliar continua processando a tarefa. O arquivo indica inícios e não comprova o resultado. Acompanhe o término pelo ID original no Deck Runner.

## Uso

- Em **Na fila**, toque em **Mac ↗** na primeira tarefa do projeto. Confira projeto, comando, árvore e orçamento de memória antes de confirmar. As tarefas seguintes ganham o botão quando chega a vez delas. O título da linha continua abrindo o log.
- Toque em **Mac** ao lado de **Na fila** e escolha o cartão do projeto. Se houver fila, confira a primeira tarefa e toque em **Enviar ao Mac**. Sem fila, **Reservar no Mac** vale por cinco minutos para o próximo envio do projeto, inclusive se vier de outra frente. O painel destaca o projeto reservado em âmbar e mostra até que horas a reserva vale.
- Toque em **Reservado** ou **Preparando** para conferir o destino e desfazer antes do início. A contagem mostra o tempo restante da reserva ou do preparo. Ao chegar a zero, aguarde o Deck confirmar a liberação. Durante a execução, o relógio mostra a duração do teste. **Cancelar** nos controles encerra a tarefa inteira. Se o Mac estiver desconectado, o pedido de cancelamento ficará pendente.
- Quando o teste começar no Mac, toque em **Mac +1** e em **Abrir log** para acompanhar a saída sem mudar o filtro de projeto. Se a janela de preparo já estiver aberta, o atalho aparece no lugar de **Desfazer reserva**. A ocupação do Deck conta só as vagas locais. O recibo completo identifica executor, arquitetura e imagem. Os comandos de consulta e seus códigos de saída continuam iguais.
- Se aparecer **Bloqueado**, toque em **Mac** para consultar o motivo. Uma recusa de envio fica visível até você trocar a seleção ou sair da janela, desde que a fila ainda permita a mesma escolha.
- A pausa geral impede novas execuções nos dois lados. CPU média de pelo menos 95% numa janela de dez segundos suspende novas admissões locais. O Deck reabre a admissão após uma janela de quinze segundos com média abaixo de 85%. Os limites de memória, disco, pressão e vagas continuam valendo. Sem leitura recente, o bloqueio extra de CPU é removido.

## Instalação opcional

Atualize o serviço pelo instalador do Deck em uma janela de manutenção. O instalador pausa a admissão e aguarda as execuções em andamento. O cliente Mac, o túnel SSH e o Docker local precisam estar funcionando. Use um contexto Docker local confiável. No Mac, a partir da raiz do checkout atualizado, construa as imagens locais e autorize explicitamente os projetos.

```sh
docker build -f Containerfile -t localhost/deck-runner:mix .
docker build -f Containerfile.audio -t localhost/deck-runner:audio .
python3 scripts/install-mac-worker.py catalogo testes estudio --audio estudio
~/.local/bin/deck-runner-mac status
```

No exemplo, os projetos cadastrados são catalogo, testes e estudio. Somente estudio usa a imagem com áudio. Confira a equivalência de qualquer imagem personalizada antes de associá-la. O instalador grava a identidade da estação, o contexto Docker, o cadastro e o ID das imagens locais. Para atualizar as imagens, alterar os projetos ou trocar de estação, aguarde o término de reservas e tarefas remotas e execute novamente o instalador. Somente os perfis Mix e Python estão disponíveis. Não use com testes que exigem arquitetura específica, recursos externos exclusivos, credenciais do host ou hardware do Deck.

A instalação cria o LaunchAgent de usuário `io.github.deck-runner.mac-worker`. Não inicia nem reinicia o Docker. O auxiliar executa a mesma árvore em Linux com até duas CPUs, sem montar o diretório pessoal ou socket Docker no container. O banco PostgreSQL roda dentro do container Mix. Volumes de dependências e compilação são separados por projeto, imagem e hash de mix.lock. Permanecem para reuso. Dados do auxiliar em `~/.local/state/deck-runner/worker` são privados. Use estes comandos para controlar a participação.

```sh
~/.local/bin/deck-runner-mac pause
~/.local/bin/deck-runner-mac resume
~/.local/bin/deck-runner-mac status
```

A pausa local afeta novas admissões. A capacidade exibida é uma estimativa que reserva 384 MiB além da memória observada dos containers. Antes de iniciar, o auxiliar verifica de novo a capacidade, o espaço em disco, a pressão de CPU da VM e a memória disponível no Linux e no macOS. Os tetos individuais continuam em 1,25, 2,5 e 5 GiB. Se a VM não comportar o teste, aguarde ou mantenha-o no Deck. Ajustar recursos do Docker Desktop pode afetar outros containers. Planeje uma janela com os responsáveis pelos serviços antes de aplicar mudanças.

## Recuperação

A seleção, a admissão local e o consumo de uma reserva usam a mesma trava de escrita do SQLite. O envio permanece enfileirado durante o preparo, com uma reserva de até dois minutos. Antes da autorização, uma recusa, expiração ou desistência libera o pacote na posição original. Depois da autorização, o Deck nunca reexecuta a tarefa por perda de sinal. O Mac registra a intenção antes de iniciar o container e consulta o estado dele ao recuperar uma sessão. A execução pode ser interrompida se a máquina cair nessa fronteira.

O Mac envia blocos de log com deslocamento confirmado e conserva a saída até receber a confirmação final. Após o prazo mais cinco minutos sem confirmação, o Deck registra interrupção e rejeita resultados atrasados. Confira se o container anterior parou antes de reenviar uma tarefa interrompida. O histórico de RAM do Deck ignora amostras do Mac.

Para desativar, pause o auxiliar, desfaça qualquer reserva, espere o resultado de tarefas remotas e descarregue somente o serviço do auxiliar com `launchctl bootout gui/$(id -u)/io.github.deck-runner.mac-worker`. Remova a plist desse serviço em ~/Library/LaunchAgents se não quiser que ele volte no login. A operação local do Deck não depende do auxiliar.
