# Typeroll Build Agent image: the frozen publication executor and its runner
# files, generated from Core by scripts/build.mjs (the same file set as the
# Cloudflare organization engine), on the pinned Node runtime.
#
# Built for the host's own architecture (linux/arm64 on Apple Silicon and ARM
# Linux, linux/amd64 elsewhere), never emulated: bubblewrap cannot create
# namespaces under emulation. The agent passes NODE_IMAGE with the pinned
# index digest (PINNED_NODE_IMAGE_DIGEST in src/core/container.mjs); the
# default below must name the same digest. Build with `npm run build` and let
# the agent build the image, or by hand:
#   docker build --platform linux/arm64 -t typeroll-build-agent:<app-version> container/.context
ARG NODE_IMAGE=node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
FROM ${NODE_IMAGE}

# The executor checks the exact runtime; fail the image build, not every build.
RUN test "$(node -p process.versions.node)" = "22.23.5" && case "$(node -p process.arch)" in x64|arm64) ;; *) exit 1 ;; esac

# bubblewrap is the build sandbox in the agent container (the executor uses
# this root-owned binary there instead of downloading its pinned amd64 one).
# nftables: the root supervisor's network rules for each step (no private
# addresses, the host or the gateway; see executor.mjs agentNetworkRules).
RUN apt-get update \
 && apt-get install -y --no-install-recommends bubblewrap ca-certificates nftables \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/typeroll-runner
COPY runner/ /opt/typeroll-runner/
# The locked static uploader, installed the way the cloud engine installs it.
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force \
 && chmod -R a+rX,go-w /opt/typeroll-runner

# The executor enables its agent-only behaviour only with this root-owned
# marker as well as TYPEROLL_BUILD_AGENT_CONTAINER=1 (see inAgentContainer).
RUN printf 'typeroll-build-agent\n' > /opt/typeroll-runner/.agent-image \
 && chown root:root /opt/typeroll-runner/.agent-image && chmod 0644 /opt/typeroll-runner/.agent-image

# Fixed paths the build scripts use. /runtime is this Node installation; /work
# is pointed at each build's work directory by the executor in container mode.
RUN ln -s /usr/local /runtime && ln -s /tmp/typeroll-agent-work /work

ENTRYPOINT ["node", "/opt/typeroll-runner/executor.mjs", "--claimed-job-stdin"]
