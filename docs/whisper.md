# Transcrever em português com a GPU do Deck

O utilitário opcional `whisper_deck.py` aceita um WAV mono PCM de 16 kHz e devolve o JSON do whisper.cpp, com texto e tempos em milissegundos. Ele usa o mesmo destino SSH do Deck Runner, inclusive `DECK_RUNNER_HOST`. É uma execução direta fora da fila de testes. O serviço da estação pode continuar na revisão instalada.

## Preparar a estação

No Deck, confira o dispositivo com `vulkaninfo --summary`. Este exemplo compila o whisper.cpp 1.9.6 em um contêiner Podman descartável. A execução usa o Vulkan do SteamOS. O modelo multilíngue large-v3-turbo Q5 ocupa 574.041.195 bytes. Confira a [origem do programa](https://github.com/ggml-org/whisper.cpp/releases/tag/v1.9.6) e o [arquivo do modelo](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-large-v3-turbo-q5_0.bin).

```sh
set -eu
umask 077
cache="$HOME/.cache/beatgrid/whisper"
mkdir -p "$cache"
cd "$cache"
git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp.git source-v1.9.6
test "$(git -C source-v1.9.6 rev-parse HEAD)" = 96ec4d9823e9d0211944172da35f9f29134af990
podman run --rm --user 0 -v "$cache:/opt/whisper" docker.io/library/ubuntu:24.04 bash -ec '
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  apt-get -qy --no-install-recommends install cmake ninja-build g++ libvulkan-dev glslc git spirv-headers spirv-tools
  cmake -S /opt/whisper/source-v1.9.6 -B /tmp/build -G Ninja \
    -DGGML_VULKAN=ON -DGGML_OPENMP=OFF -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_EXE_LINKER_FLAGS="-static-libgcc -static-libstdc++"
  cmake --build /tmp/build -j 4 --target whisper-cli
  install -m 755 /tmp/build/bin/whisper-cli /opt/whisper/whisper-cli-vulkan
'
model=ggml-large-v3-turbo-q5_0.bin
curl -fL --retry 3 "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/$model" -o "$model.part"
echo "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2  $model.part" | sha256sum -c -
mv "$model.part" "$model"
```

## Usar a partir do Mac

A partir deste repositório, use um diretório de saída que já exista. O nome em `-m` identifica o modelo instalado na estação. A transferência contém apenas o áudio da solicitação. Cada chamada cria seu diretório privado no Deck e grava o JSON no destino local somente após a conclusão. Uma queda do SSH ou o encerramento do processo no Mac interrompe a inferência depois que a estação detecta a desconexão. A chamada também tem limite de uma hora na estação, que inclui o envio do áudio e a espera pela GPU.

```sh
./whisper_deck.py -m ggml-large-v3-turbo-q5_0.bin -l pt \
  -f /caminho/trecho.wav -oj -of /caminho/resultado
```

Para selecionar o Deck em uma execução do Beatgrid, indique o caminho absoluto de `whisper_deck.py` em `BEATGRID_WHISPER_EXECUTABLE` e o arquivo de modelo local correspondente em `BEATGRID_WHISPER_MODEL`. Para voltar ao Mac, use o executável `whisper-cli` local. A transcrição estima o que foi cantado e quando. Uma revisão humana das frases é necessária antes de tratá-las como letra confirmada.


O adaptador também aceita a combinação de alinhamento do Beatgrid: `-nfa -dtw large.v3.turbo -mc 0 -ojf`. O JSON completo conserva os tokens e seus tempos, sem convertê-los para transcrições simples. Uma trava por estação serializa a inferência Vulkan para evitar que vários modelos disputem simultaneamente a memória compartilhada; os clientes aguardam sem iniciar outro modelo e podem desconectar.
