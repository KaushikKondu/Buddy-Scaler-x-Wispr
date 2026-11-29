# Local speech-to-text: whisper.cpp HTTP server with a multilingual model (needed for Hinglish).
FROM debian:bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
ARG WHISPER_CPP_REF=v1.7.5
RUN git clone --depth 1 --branch ${WHISPER_CPP_REF} https://github.com/ggml-org/whisper.cpp /src
WORKDIR /src
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF \
  && cmake --build build -j"$(nproc)" --config Release --target whisper-server
# Multilingual model; "small-q5_1" (~190 MB) keeps CPU latency acceptable. Override with --build-arg.
ARG WHISPER_MODEL=small-q5_1
RUN bash ./models/download-ggml-model.sh ${WHISPER_MODEL}

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates && rm -rf /var/lib/apt/lists/*
ARG WHISPER_MODEL=small-q5_1
ENV WHISPER_MODEL=${WHISPER_MODEL} WHISPER_THREADS=4
COPY --from=build /src/build/bin/whisper-server /usr/local/bin/whisper-server
COPY --from=build /src/models/ggml-${WHISPER_MODEL}.bin /models/
EXPOSE 8080
CMD ["sh", "-c", "exec whisper-server --host 0.0.0.0 --port 8080 -t ${WHISPER_THREADS} -m /models/ggml-${WHISPER_MODEL}.bin"]
