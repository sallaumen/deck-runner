# Transcodificação de vídeo na unidade AMD do Deck

`video_deck.py` é um utilitário **opt-in** para gerar MP4 H.264 Main, áudio AAC quando presente, pixel format yuv420p, dimensões pares e lado maior de até 1280 pixels, sem aumentar vídeos pequenos. Foi pensado para os vídeos de workshop do O Grupo de Estudos; não altera a fila de testes, os projetos cadastrados, o serviço, nem seu FFmpeg padrão.

## Pré-requisitos

- Deck já acessível por SSH pelo mesmo destino do Deck Runner.
- Deck com FFmpeg, driver AMD VA-API e `/dev/dri/renderD128` acessível à conta de desktop. `vainfo --display drm --device /dev/dri/renderD128` deve mostrar `VAProfileH264Main` com `VAEntrypointEncSlice`.
- Mac com Python 3.11+ e `ffprobe`.

```sh
./video_deck.py '/caminho/original.mov' '/caminho/resultado.mp4'
```

O arquivo original (até 1 GiB) é enviado por SSH para um diretório privado temporário no Deck. A entrada precisa ser um vídeo decodificável. O FFmpeg usa `h264_vaapi`, limita as threads de decodificação e executa com prioridade de CPU reduzida. Redimensionamento e áudio ainda podem usar CPU; a codificação usa a unidade de vídeo dedicada, que não é a mesma coisa que inferência Vulkan. A trava local do Deck serializa encodes de vídeo e é liberada antes da devolução do MP4, para que uma rede lenta não segure o próximo; ela é independente da trava do Whisper. A telemetria de GPU 3D pode não refletir toda a atividade do motor de vídeo.

O orçamento de vídeo é 2 Mbit/s e o áudio usa AAC a 128 kbit/s, quando presente. A saída tem `faststart`. O Mac verifica o codec, formato, dimensões e duração antes de substituir atomicamente o destino. Em erro (inclusive driver indisponível, falha de rede ou formato incompatível), o comando retorna código não zero e preserva o destino anterior; não troca silenciosamente para `libx264`. A aplicação chamadora pode decidir se tenta sua implementação CPU já existente.

A transcodificação usa uma execução SSH direta, fora da fila. Não é uma política automática para todos os testes Mix nem um instalador de drivers. Evite muitas transferências simultâneas e arquivos grandes quando o Deck estiver sob carga; os encodes são serializados, mas os uploads podem se sobrepor. Antes de ativar em produção, meça qualidade, tamanho, duração, orientação (incluindo metadados de rotação), áudio e latência em um corpus autorizado de vídeos reais. A taxa fixa não equivale ao CRF do `libx264`, e a transferência de rede pode tornar o processamento remoto mais lento para arquivos curtos.
