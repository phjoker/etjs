.PHONY: client dev test docker

# Build the WebAssembly client (needs the Emscripten SDK, see README)
client:
	@./scripts/build-client.sh

# Website, game client, gateway and download proxy on http://127.0.0.1:8080
dev:
	@npm run dev

test:
	@npm test

docker: client
	@docker compose build
