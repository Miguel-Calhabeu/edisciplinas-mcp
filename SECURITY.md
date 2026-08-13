# Política de Segurança

## Reportando vulnerabilidades

Se você encontrar uma vulnerabilidade de segurança neste projeto, por favor reporte de forma responsável.

**Não abra uma issue pública para vulnerabilidades de segurança.**

Em vez disso, envie um email para o mantenedor do projeto descrevendo:
- A vulnerabilidade encontrada
- Passos para reproduzir
- Impacto potencial

Responderemos o mais rápido possível e trabalharemos em uma correção antes de qualquer divulgação pública.

## Modelo de segurança do token

O token do Moodle Web Services é a credencial principal deste projeto. As proteções implementadas:

1. **Armazenamento**: quando configurado por arquivo, salvo com permissões 600 (somente proprietário) no macOS/Linux. No Windows, o `chmod` é sem efeito; restrição manual é recomendada. `EDISCIPLINAS_TOKEN` é uma alternativa para ambientes headless e fica exposta a inspetores do processo.

2. **Nunca exposto**: o token nunca aparece em:
   - Saída padrão (stdout) — reservada para protocolo MCP
   - Logs de diagnóstico
   - Respostas de ferramentas MCP
   - Mensagens de erro (redação de tokens alfanuméricos de 32 caracteres)

3. **Transmissão**: enviado apenas via POST body para `webservice/rest/server.php` (não em query parameters para WS). Para download de arquivos (`pluginfile.php`), o token vai em query parameter — padrão esperado pelo Moodle.

4. **Variáveis de ambiente**: `EDISCIPLINAS_TOKEN` é suportado para ambientes CI/headless, mas documentado como visível em `ps` e inspetores de processo.

## Práticas recomendadas

- Nunca compartilhe seu token
- Nunca coloque o token em argv ou flags de linha de comando
- Use `EDISCIPLINAS_CONFIG` apenas para apontar para um arquivo regular e não simbólico; mantenha o token nesse arquivo ou em um gerenciador de segredos, nunca em argv
- Revogue tokens comprometidos em [edisciplinas.usp.br/user/managetoken.php](https://edisciplinas.usp.br/user/managetoken.php)
- Nunca desabilite verificação TLS (`NODE_TLS_REJECT_UNAUTHORIZED=0`)

## TLS e redes corporativas

Em ambientes com inspeção TLS (proxy corporativo), configure `NODE_EXTRA_CA_CERTS` apontando para o bundle de CA. O caminho do certificado CA não é um segredo — é seguro documentar e compartilhar.
