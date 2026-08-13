# Changelog

Todas as mudanças notáveis neste projeto serão documentadas neste arquivo.

O formato é baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [1.0.0] - 2026-08-14

### Adicionado
- Servidor MCP com 6 ferramentas: `diagnose`, `list_courses`, `get_course_content`, `get_activity_content`, `download_file`, `search_courses`
- CLI com comandos: `setup`, `serve` (ou sem argumentos), `status`, `validate`
- Suporte multiplataforma: macOS, Linux, Windows, WSL
- Caminhos de configuração por plataforma (macOS Application Support, Linux XDG, Windows APPDATA)
- Caminhos de cache por plataforma (macOS Library/Caches, Linux XDG_CACHE_HOME, Windows LOCALAPPDATA)
- Variável de ambiente `EDISCIPLINAS_CONFIG` para override do caminho de configuração
- Variáveis de ambiente `EDISCIPLINAS_TOKEN` e `EDISCIPLINAS_BASE_URL` para ambientes CI/headless
- Validação de token alfanumérico (32 caracteres)
- Sanitização HTML com parser de pilha estrutural
- Validação de URL contra origens USP permitidas
- Download de arquivos com limite de tamanho, prevenção de path traversal e nome seguro
- Proteção contra symlink no arquivo de configuração
- Redação de tokens em mensagens de erro
- Documentação completa em português brasileiro

### Segurança
- Token armazenado com permissões 600 (Unix)
- Token nunca exposto em stdout, logs ou respostas de ferramentas
- URLs de download validadas contra origem Moodle configurada
- Rejeição de URLs com credenciais incorporadas
- Nunca desabilita verificação TLS
