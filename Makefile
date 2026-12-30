# Task entry point. `make help` lists targets.
SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help

.PHONY: help docs check test e2e

help: ## List targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  %-14s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

docs: ## Check doc structure, links and decision references
	agentdoc check

check: docs ## Docs, format, lint, types, tests, build
	@echo "add format, lint, type, test and build commands here"

test: ## Run unit and integration tests
	@echo "No packages implemented yet; see docs/testing.md" >&2
	@exit 1

e2e: ## Run end-to-end tests
	@echo "No packages implemented yet; see docs/testing.md" >&2
	@exit 1
