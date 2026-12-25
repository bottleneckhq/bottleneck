PREFIX ?= $(HOME)/.local
VERSION ?= dev

.PHONY: build test install uninstall

build:
	go build -trimpath -ldflags "-s -w -X main.version=$(VERSION)" -o bin/bottleneck .

test:
	test -z "$$(gofmt -l .)"
	go vet ./...
	go test ./...

install: build
	mkdir -p "$(PREFIX)/bin"
	install -m 755 bin/bottleneck "$(PREFIX)/bin/bottleneck"
	test -e "$(PREFIX)/bin/bn" || ln -s bottleneck "$(PREFIX)/bin/bn"

# Run `bottleneck uninstall` first to remove the agent hooks. Your tasks are kept.
uninstall:
	rm -f "$(PREFIX)/bin/bottleneck"
	if [ "$$(readlink "$(PREFIX)/bin/bn")" = bottleneck ]; then rm "$(PREFIX)/bin/bn"; fi
