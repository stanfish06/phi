# Task entry point. `make help` lists targets.
SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

.PHONY: help docs format format-check lint typecheck unit test e2e build install uninstall check

help: ## List targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  %-14s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

docs: ## Check doc structure, links and decision references
	agentdoc check

format: ## Format TypeScript sources
	bun run format

format-check: ## Check TypeScript formatting
	bun run format:check

lint: ## Lint TypeScript sources
	bun run lint

typecheck: ## Type-check all workspaces
	bun run typecheck

unit: ## Run unit and integration tests (excluding CLI process e2e)
	bun test packages apps/mail apps/proxy apps/cli/src/cli-ui.test.ts

test: ## Run all bun tests
	bun test

e2e: ## Run CLI lifecycle end-to-end tests
	bun test apps/cli/src/cli.integration.test.ts apps/cli/src/email.integration.test.ts apps/cli/src/imap.integration.test.ts apps/cli/src/backup.integration.test.ts apps/cli/src/migrate.integration.test.ts apps/cli/src/proxy.integration.test.ts

BUILD_DIR ?= build
BINDIR ?= $(HOME)/.local/bin

build: ## Compile standalone phi binary into build/phi
	mkdir -p $(BUILD_DIR)
	bun build --compile apps/cli/src/index.ts --outfile $(BUILD_DIR)/phi
	$(BUILD_DIR)/phi --help >/dev/null

install: build ## Install standalone phi binary to $(BINDIR)/phi (no Bun needed at runtime)
	install -d "$(BINDIR)"
	install -m 0755 "$(BUILD_DIR)/phi" "$(BINDIR)/phi"

uninstall: ## Remove installed phi binary from $(BINDIR)
	rm -f "$(BINDIR)/phi"

check: docs format-check lint typecheck test ## Full check
