# Guia Multiplataforma e Solução de Problemas

## Plataformas suportadas

| Plataforma | Status | Observações |
|------------|--------|-------------|
| macOS | ✅ Testado | Config em `~/Library/Application Support/` |
| Linux | ✅ Testado | Respeita `XDG_CONFIG_HOME` e `XDG_CACHE_HOME` |
| Windows | ✅ Suportado | Config em `%APPDATA%` (fallback em `%USERPROFILE%\AppData\Roaming`); permissões de arquivo são no-op |
| WSL | ✅ Suportado | Comporta-se como Linux |

## Caminhos por plataforma

### Configuração (`config.json`)

- **macOS**: `~/Library/Application Support/edisciplinas/config.json`
- **Linux**: `~/.config/edisciplinas/config.json` (ou `$XDG_CONFIG_HOME/edisciplinas/config.json`)
- **Windows**: `%APPDATA%\edisciplinas\config.json` (fallback: `%USERPROFILE%\AppData\Roaming\edisciplinas\config.json`)

### Cache e downloads

- **macOS**: `~/Library/Caches/edisciplinas-mcp/downloads/`
- **Linux**: `~/.cache/edisciplinas-mcp/downloads/` (ou `$XDG_CACHE_HOME/edisciplinas-mcp/downloads/`)
- **Windows**: `%LOCALAPPDATA%\edisciplinas-mcp\downloads\` (fallback: `%USERPROFILE%\AppData\Local\edisciplinas-mcp\downloads\`)

## Nomes de arquivo no Windows

O servidor sanitiza nomes de arquivo removendo caracteres reservados no Windows: `< > : " | ? * \ /` e caracteres de controle. Isso funciona corretamente em todos os sistemas operacionais.

## Permissões de arquivo

- **macOS/Linux**: o arquivo de configuração é criado com permissões `0o600` (apenas proprietário pode ler/escrever). O diretório é `0o700`.
- **Windows**: `fs.chmod()` é uma operação sem efeito no Windows. Recomenda-se restringir manualmente o acesso do arquivo de configuração ao seu usuário via propriedades de segurança.

## Problemas comuns

### "Configuration not found"

Execute:

```bash
npx edisciplinas-mcp setup
```

Se usar um caminho customizado:

```bash
export EDISCIPLINAS_CONFIG=/caminho/para/config.json
npx edisciplinas-mcp setup
```

O diretório pai precisa existir e o caminho deve apontar para um arquivo regular, não para um link simbólico. O arquivo é criado com permissões 600 no macOS/Linux.

### Erro de certificado TLS / "self-signed certificate in certificate chain"

Seu ambiente pode usar um proxy com inspeção TLS (comum em redes corporativas).

**Solução**: configure `NODE_EXTRA_CA_CERTS` apontando para o bundle de CA:

```bash
export NODE_EXTRA_CA_CERTS=/caminho/para/ca-bundle.pem
```

Nos clientes MCP, adicione no campo `env`:

```json
{
  "env": {
    "NODE_EXTRA_CA_CERTS": "/caminho/para/ca-bundle.pem"
  }
}
```

**Nunca** use `NODE_TLS_REJECT_UNAUTHORIZED=0`.

### "Invalid token" / Token rejeitado

1. Verifique o token em [edisciplinas.usp.br/user/managetoken.php](https://edisciplinas.usp.br/user/managetoken.php)
2. O token deve ter 32 caracteres alfanuméricos
3. Deve ser criado para **"Moodle mobile web service"**
4. Regenere o token se necessário e rode o setup novamente

### Erro 500 / "site accessible but MCP could not authenticate"

Possíveis causas:
- Token inválido ou expirado
- Serviço web mobile não habilitado para seu usuário
- Funções WS necessárias não disponíveis

Verifique com:

```bash
npx edisciplinas-mcp validate
```

Se funções estiverem faltando, contate o STI (sti@usp.br) solicitando acesso ao Moodle mobile web service.

### Timeout de conexão

Verifique se `edisciplinas.usp.br` está acessível da sua rede. O timeout padrão é 30 segundos (configurável).

### `npx` não encontrado no Windows

Use `cmd` como wrapper:

```json
{
  "command": "cmd",
  "args": ["/c", "npx", "edisciplinas-mcp"]
}
```

Ou instale globalmente:

```bash
npm install -g edisciplinas-mcp
```

E use:

```json
{
  "command": "edisciplinas-mcp",
  "args": []
}
```

### Espaços em caminhos

O servidor usa `path.join()` do Node.js, que lida corretamente com espaços em caminhos. Se encontrar problemas com `npx`, tente a instalação global.

## Ambiente CI / headless

Para setups automatizados sem interação:

```bash
# Via variáveis de ambiente (visível em ps/inspetores)
export EDISCIPLINAS_TOKEN="seu-token-aqui"
export EDISCIPLINAS_BASE_URL="https://edisciplinas.usp.br"

# Ou crie o arquivo diretamente
mkdir -p ~/.config/edisciplinas
cat > ~/.config/edisciplinas/config.json << 'EOF'
{
  "baseUrl": "https://edisciplinas.usp.br",
  "token": "seu-token-aqui"
}
EOF
chmod 600 ~/.config/edisciplinas/config.json
```
