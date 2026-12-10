# Central de aceleradores

A fila existente continua responsável por testes e compilação. Os adaptadores explícitos de vídeo e áudio usam unidades diferentes e registram recibos de trabalho reais no Deck, sem copiar nomes de arquivos, áudio, letras, vídeos ou resultados para a telemetria.

| Unidade | Trabalho | Medição |
|---|---|---|
| CPU | Mix, lint, builds | `/api/telemetry` e fila existente |
| GPU Vulkan | Whisper/alinhamento de tokens | `gpu_percent`; recibos Vulkan |
| VCN (AMD) | H.264 VA-API | `vcn_percent` quando o driver fornece; recibos VA-API |

Para consultar a estação antes mesmo de instalar uma revisão do servidor:

```sh
./acceleratorctl.py capabilities
./acceleratorctl.py status --hours 24
python3 scripts/accelerator-preview.py
```

A prévia ao vivo abre em `http://127.0.0.1:4042/accelerators` e consulta o Deck via SSH e pelo túnel existente, sem modificar a fila. Após atualização normal do serviço, o painel também estará em `http://127.0.0.1:4040/accelerators`.

## Medição explícita

```sh
python3 scripts/benchmark-accelerator.py video /caminho/video.mov --local-cpu-reference
python3 scripts/benchmark-accelerator.py whisper /caminho/audio-mono-16k.wav
```

A medição executa somente o arquivo escolhido, não é automática e descarta as saídas temporárias. O JSON informa tempo total, duração da entrada, tamanho, codec, SSIM de vídeo e novos recibos correspondentes. O tempo de execução do motor não inclui transferência; o tempo do cliente inclui SSH. A referência CPU roda no Mac e **não** permite concluir que a GPU do Deck é mais rápida que sua própria CPU. SSIM é uma métrica objetiva de semelhança, não substitui inspeção de qualidade de vídeos reais. Para Whisper, confira também a qualidade de transcrição em material autorizado.

O endpoint `/api/accelerators?hours=6|24|168` lista estados ativos, últimos recibos e 24 intervalos de segundos de trabalho reais por motor. É diferente de utilização instantânea pelo driver. O histórico começa quando clientes novos passam a emitir recibos; ausência de recibo antigo não significa ausência de atividade histórica. Recibos são retidos por até sete dias e a leitura abrange até 2.000 registros mais recentes. O estado concluído confirma a execução e o retorno no Deck; o cliente ainda valida o artefato antes de publicá-lo no Mac. Se um worker morrer sem finalizar o recibo, o PID/start-time/boot do Linux permite mostrá-lo como interrompido.

When shared RAM is scarce, Vulkan waits below 3 GiB available and VA-API below 2 GiB. These are conservative admission floors, not allocations or hardware limits. The existing engine locks and cancellation leases still apply; an unavailable memory sensor does not manufacture a value. The console identifies shared-memory waiting separately.

## Histórico físico e de fila

O serviço coleta uma amostra a cada 10 segundos, mesmo sem um painel aberto, em um SQLite separado da fila. O endpoint `/api/hardware-history?hours=1|6|24|168` agrega em 60 intervalos com média, pico e quantidade de amostras por sensor. Uma leitura ausente é `null`, não zero; períodos anteriores ao início da coleta ficam vazios. A prévia no Mac usa seu próprio SQLite temporário (opcionalmente `--history CAMINHO`), com cache SSH para evitar sondagens duplicadas. Os históricos do Mac e do Deck não são mesclados automaticamente.
