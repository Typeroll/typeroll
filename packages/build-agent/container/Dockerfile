# Typeroll Build Agent image: the frozen publication executor and its runner
# files, generated from Core by scripts/build.mjs (the same file set as the
# Cloudflare organization engine), on the pinned Node runtime.
#
# Built for the host's own architecture (linux/arm64 on Apple Silicon and ARM
# Linux, linux/amd64 elsewhere), never emulated: bubblewrap cannot create
# namespaces under emulation. Build with `npm run build` and let the agent
# build the image, or by hand:
#   docker build --platform linux/arm64 --build-arg NODE_IMAGE=node:22.23.5-bookworm-slim@sha256:<digest> -t typeroll-build-agent:<core-version> container/.context
ARG NODE_IMAGE=node:22.23.5-bookworm-slim
FROM ${NODE_IMAGE}

# The executor checks the exact runtime; fail the image build, not every build.
RUN test "$(node -p process.versions.node)" = "22.23.5" && case "$(node -p process.arch)" in x64|arm64) ;; *) exit 1 ;; esac

# bubblewrap is the build sandbox in the agent container (the executor uses
# this root-owned binary there instead of downloading its pinned amd64 one).
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/typeroll-runner
COPY runner/ /opt/typeroll-runner/
# The locked static uploader, installed the way the cloud engine installs it.
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force \
 && chmod -R a+rX /opt/typeroll-runner

# Fixed paths the build scripts use. /runtime is this Node installation; /work
# is pointed at each build's work directory by the executor in container mode.
RUN ln -s /usr/local /runtime && ln -s /tmp/typeroll-agent-work /work

ENTRYPOINT ["node", "/opt/typeroll-runner/executor.mjs", "--claimed-job-stdin"]
