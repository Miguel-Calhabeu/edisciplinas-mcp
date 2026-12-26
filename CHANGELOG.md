# Changelog

Todas as mudanças notáveis neste projeto serão documentadas neste arquivo.

O formato é baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/lang/pt-BR/).

## [1.1.0] - 2026-12-25

### Adicionado
- Ferramentas `get_upcoming_deadlines`, `list_assignments`, `list_forums`, `list_forum_discussions` e `get_forum_discussion` (por @NicolasRisso, #2)
- Anotações MCP em todas as ferramentas e comandos `--help` e `--version` (por @NicolasRisso, #2)
- Destino das atividades do tipo URL, marcado com `external` quando fica fora da USP
- Datas das atividades e texto de disponibilidade em `get_course_content`
- Variável `EDISCIPLINAS_DOWNLOAD_DIR` para escolher o diretório de downloads

### Alterado
- `destDir` em `download_file` só aceita caminhos dentro do diretório de downloads. Para baixar em outro lugar, defina `EDISCIPLINAS_DOWNLOAD_DIR`
- O timeout de download passa a contar inatividade, não a transferência inteira
- `zod` 4 e `@modelcontextprotocol/sdk` 1.32, sem vulnerabilidades conhecidas

### Corrigido
- `search_courses` nunca usava a busca do servidor, por enviar um parâmetro inválido, e o fallback ignorava disciplinas fora do período atual
- `download_file` salvava mensagens de erro e páginas do Moodle como se fossem o arquivo
- `get_activity_content` perdia o conteúdo de atividades sem função dedicada
- `get_activity_content` não trazia o texto de páginas nem a descrição de arquivos, porque o Moodle envia `legacyfileslast` nulo
- Entidades HTML como `&ccedil;` e `&#231;` não eram decodificadas
- `validate` não testava nada entre semestres, sem disciplinas em andamento
- Retry, limite de requisições concorrentes e paginação (por @NicolasRisso, #2)

### Segurança
- Lista de URLs permitidas aceitava domínios como `www.usp.br.evil.com` (por @NicolasRisso, #2)
- Gravação atômica da configuração, entrada do token oculta no `setup` e redação do token em mais mensagens (por @NicolasRisso, #2)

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
