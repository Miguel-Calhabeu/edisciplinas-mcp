# Como Contribuir

Contribuições são bem-vindas! Este projeto foi desenvolvido com apoio de LLMs, mas valorizamos contribuições humanas responsáveis.

## Pré-requisitos

- Node.js >= 22
- npm
- Token do Moodle Web Services (para testes autenticados)

## Ambiente de desenvolvimento

```bash
# Clone o repositório
git clone https://github.com/Miguel-Calhabeu/edisciplinas-mcp.git
cd edisciplinas-mcp

# Instale dependências
npm install

# Compile TypeScript
npm run build

# Execute testes
npm test

# Verifique tipos
npm run typecheck
```

## Estrutura do projeto

```
src/
├── cli.ts              # CLI: setup, status, validate, inicia servidor
├── server.ts           # Servidor MCP, transporte stdio
├── client/
│   └── moodle-ws.ts    # Cliente Moodle WS (fetch, retry, rate limit, download)
├── config/
│   └── loader.ts       # Carregamento de config, caminhos multiplataforma, schema Zod
├── tools/
│   └── index.ts        # 6 ferramentas MCP
└── utils/
    └── sanitize.ts     # Sanitizador HTML→texto com pilha estrutural
```

## Fluxo de trabalho

1. Fork o repositório
2. Crie uma branch: `git checkout -b minha-feature`
3. Faça suas alterações
4. Rode os testes: `npm test`
5. Verifique tipos: `npm run typecheck`
6. Commit com mensagem descritiva
7. Abra um Pull Request

## Testes

Os testes estão em `tests/` e usam Jest. Para rodar:

```bash
npm test
```

Testes que dependem de autenticação real precisam de um token válido configurado via `npx edisciplinas-mcp setup`.

## Convenções de código

- TypeScript estrito (`strict: true`)
- ESM (`"type": "module"`)
- Nunca expor tokens em logs, erros ou saída de ferramentas
- Todo HTML de conteúdo deve ser sanitizado antes de retornar ao modelo
- URLs validadas contra origens permitidas (domínios USP)
- Caminhos de arquivo multiplataforma (macOS, Linux, Windows)

## Segurança

Veja [SECURITY.md](SECURITY.md) para a política de segurança completa.

**Nunca** commite tokens, senhas ou credenciais. O `.gitignore` cobre `config.json` e `.env`.

## Dúvidas?

Abra uma issue no GitHub ou entre em contato com o mantenedor.
