# CDI/LabSoci — migração PostgreSQL (pacote de integração)

Base: ZIP `Site_ClubedoImprovisoeLabsoci-main`, snapshot de 20/11/2026. Este pacote é um **overlay**: contém somente arquivos novos ou substitutos da camada de dados, não o frontend nem o banco pessoal. Não copie por cima de alterações de outros integrantes sem comparar. Use branch própria e banco local descartável. PostgreSQL 17 foi escolhido como alvo conservador. O SQL e a integração foram preparados, mas a execução em PostgreSQL real depende da validação local.

## Modelo e regras adotadas

```mermaid
erDiagram
  projetos ||--o{ eventos : identifica
  categorias o|--o{ eventos : classifica
  imagens o|--o{ eventos : capa
  eventos ||--o{ evento_membro : equipe
  membros ||--o{ evento_membro : integra
  eventos ||--o{ evento_imagem : galeria
  imagens ||--o{ evento_imagem : referencia
  eventos ||--o{ evento_tag : possui
```

- Oito tabelas, uma view `eventos_api` para manter o formato de resposta React. `proj` e `categoria` são códigos de domínio, não IDs artificiais. `categoria` é opcional. Códigos da UI: `apresentacao`, `oficina`, `terca`, `Ensaio`; projetos `cdi`, `lab`, `-`.
- Datas DATE e horas TIME(0); datas serializadas pela view no formato YYYY-MM-DD. Booleanos PostgreSQL são compatíveis com os tipos do frontend. Entrada TEXT porque a UI admite texto livre, e matrícula TEXT porque é identificador. Não foi adicionada classificação indicativa, ausente do schema atual.
- A capa é opcional e referencia `imagens.id`; URL única permite compartilhar imagem entre capa e galeria. `membros.foto_url` mantém referências existentes e guarda a rota do backend para novas fotos do Drive; fotos locais existentes podem ser transferidas pelo script de migração. `evento_tag` permite várias tags por evento. Excluir eventos remove seus vínculos. A API de membros avisa antes de remover um membro vinculado e, após confirmação, exclui apenas os vínculos do membro; os eventos permanecem.
- O CRUD administrativo de membros e a edição de eventos validam e convertem as imagens enviadas para WebP. Na Vercel, fotos de membros e capas de evento ficam em uma pasta privada do Google Drive; o backend transmite as imagens aos visitantes somente enquanto referenciadas no banco, sem tornar os arquivos públicos no Drive. Localmente, sem credenciais do Drive, os arquivos ficam em `UPLOADS_DIR/membros` e `UPLOADS_DIR/eventos`. A matrícula não é retornada nas APIs públicas. O usuário local do Docker é proprietário/superusuário do cluster: antes de produção, criar papel de aplicação separado com privilégios mínimos, configurar TLS e backups. Não usar as senhas de exemplo em produção.

## 1. Preparação (PowerShell, na raiz do projeto)

1. Pare o servidor original e guarde uma cópia privada do `database.db` fora do repositório. Mantenha o ZIP original intacto.
2. Crie uma branch, se estiver usando Git: `git switch -c feature/postgresql`.
3. Extraia o conteúdo deste pacote na raiz do projeto original; compare `server.cjs` e `.gitignore` com alterações mais recentes da equipe. Não substitua `src/`, `public/` ou o SQLite. O backend deste pacote corresponde exatamente ao snapshot analisado, não a commits novos.
4. Copie `.env.example` para `.env` se ainda não existir. Se já existir, acrescente os campos `PG*` sem perder credenciais administrativas existentes. Preencha as senhas localmente. Gere `SESSION_SECRET` com `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.

## 2. PostgreSQL local (Docker Desktop ou Docker Engine/WSL2)

Na raiz do projeto, com Docker Compose disponível, execute:

```powershell
docker compose up -d postgres
docker compose ps
docker compose exec -T postgres pg_isready -U cdi_app -d cdi
```

A porta no host é 5433; a interna é 5432. Se alterar PGUSER ou PGDATABASE, adapte os comandos abaixo. Não reutilize um volume existente de outro projeto. Não execute `docker compose down -v` se houver dados que queira preservar.

```powershell
docker compose cp database/migrations/001_schema.sql postgres:/tmp/001_schema.sql
docker compose exec -T postgres psql -U cdi_app -d cdi -v ON_ERROR_STOP=1 -f /tmp/001_schema.sql
```

A migração de esquema é transacional e deve ser executada **uma vez** em banco vazio. Se falhar, envie o erro; não apague volumes nem tente forçar a criação. Confirme:

```powershell
docker compose exec -T postgres psql -U cdi_app -d cdi -c "\dt"
```

Esperado: oito tabelas. A view `eventos_api` aparece em `\dv`.

## 3. Preparar migração do SQLite (não altera o original)

Com Python 3.10+ instalado, execute:

```powershell
py -3 database/scripts/migrate_sqlite.py database.db
```

Caso `py` não esteja disponível, use `python` ou `python3`. O script abre o SQLite somente para leitura, verifica integridade e FK, confere SHA-256 antes/depois e gera `database/private/import.sql`, `quarentena.json` e `relatorio.json`. **Não compartilhe import.sql nem o SQLite**, pois contêm matrículas. O relatório de contagens não contém valores de matrículas.

Resultado constatado ao executar o script contra o ZIP: 60 eventos, 14 membros, 9 vínculos evento-membro; 54 eventos teste excluídos do lote, evento 58 Ensaio Aberto em quarentena por data inválida (`0`), 5 eventos aptos, todos os 9 vínculos aptos, 14 matrículas. O horário 06:02 de Oficina de música permanece inalterado até autorização. As sequências são ajustadas para preservar IDs e evitar reutilizar o ID 58 reservado.

Se a equipe confirmar a data do evento 58 **antes da importação**, regenere com `--data-ensaio AAAA-MM-DD` substituindo pela data real. Não use data inventada. Após importar, não execute novamente o lote sobre banco povoado; recuperar evento 58 exigirá inserção específica revisada.

Confira o relatório antes de executar o lote:

```powershell
Get-Content database/private/relatorio.json
```

## 4. Importar e auditar

```powershell
docker compose cp database/private/import.sql postgres:/tmp/cdi-import.sql
docker compose exec -T postgres psql -U cdi_app -d cdi -v ON_ERROR_STOP=1 -f /tmp/cdi-import.sql
docker compose exec -T postgres rm -f /tmp/cdi-import.sql
docker compose cp database/scripts/validate.sql postgres:/tmp/cdi-validate.sql
docker compose exec -T postgres psql -U cdi_app -d cdi -v ON_ERROR_STOP=1 -f /tmp/cdi-validate.sql
```

O lote verifica destino vazio, contagens e diferenças de conteúdo bidirecionais antes do COMMIT. Esperado (sem data corrigida): eventos 5, membros 14, evento_membro 9, imagens 0, evento_imagem 0, evento_tag 0, projetos 3, categorias 4, matrículas 14, órfãos 0, eventos teste 0. Com data corrigida, eventos 6; demais quantidades iguais para o snapshot. A validação usa somente metadados, contagens e dados públicos de eventos, sem listar matrículas.

## 5. Integração Node.js

O backend usa PostgreSQL e requer Node.js 22 ou mais recente. Configure as variáveis PostgreSQL, credenciais de administrador e `SESSION_SECRET` no `.env`. Sem configuração de Drive, uploads locais usam `UPLOADS_DIR`:

```powershell
npm install
npm run build
npm start
```

O servidor exige schema pronto e mantém os contratos de login, logout, sessão e eventos/membros/galeria/tags. A porta padrão é 3000. Para desenvolvimento do React, opcionalmente execute `npm run dev` em outro terminal (proxy `/api` já existente). Sem Drive, os uploads locais exigem armazenamento persistente; não use o disco efêmero de uma plataforma serverless.

### Neon e backend na Vercel

Para conectar o backend a um Neon provisionado pela integração da Vercel, configure `NEON_DATABASE_URL` (com o prefixo `NEON`), `NEON_URL` ou `DATABASE_URL` nas variáveis do projeto. `db.cjs` prioriza `NEON_DATABASE_URL`, usa TLS com validação de certificado e mantém as variáveis `PG*` para o PostgreSQL local. Use a URL pooled recomendada pelo Neon para as requisições da aplicação.

A migração `database/migrations/001_schema.sql` deve ser aplicada uma única vez no banco Neon vazio, usando `psql` com a conexão direta/unpooled. O Query editor do Neon pode rejeitar o arquivo inteiro por conter vários comandos. Aplicar o schema não importa os dados locais.

O frontend continua sendo o build estático do Vite. A Function `api/[...path].js` encaminha `/api/*` para o Express (`server.cjs`), incluindo a rota proxy de imagens; mantenha o framework Vercel como **Vite** para publicar o frontend e a Function juntos. Configure as variáveis de banco, admin, sessão e Drive no ambiente Vercel **Production** e **Preview** e faça deploy. Consulte também a documentação de [Vercel Functions para Node.js](https://vercel.com/docs/functions/runtimes/node-js).

### Uploads privados no Google Drive

Os arquivos permanecem privados no Meu Drive. Dentro de `Site`, fotos de membros são guardadas em `Membros`; fotos de eventos ficam em `ano/sigla do mês/evento` (por exemplo, `2026/Mar/Mostra`). As siglas dos meses são `Jan`, `Fev`, `Mar`, `Abr`, `Mai`, `Jun`, `Jul`, `Ago`, `Set`, `Out`, `Nov` e `Dez`. Essas pastas são criadas quando o primeiro arquivo do respectivo destino é enviado. O site exibe imagens por rotas públicas do backend, limitadas às imagens ainda referenciadas no banco; visitantes podem ver as imagens, mas não recebem acesso direto ao Drive. A organização se aplica a novos uploads e à migração de fotos locais de membros; arquivos já enviados ao Drive não são movidos automaticamente. Na edição de um evento, selecione um arquivo JPEG, PNG ou WebP de até 5 MB para substituir a capa e até 10 novas fotos JPEG, PNG ou WebP de até 4 MB cada por salvamento para a galeria. A capa e as alterações do evento são salvas juntas; as fotos da galeria são enviadas uma a uma depois de salvar os dados, para respeitar o limite de tamanho das requisições serverless. Se nenhum arquivo de capa for escolhido, a capa atual é mantida.

1. No [Google Cloud Console](https://console.cloud.google.com/), crie ou selecione um projeto e ative **Google Drive API**.
2. Configure a tela de consentimento OAuth como **External**, informe os dados exigidos pelo Google e crie um cliente OAuth do tipo **Web application**. Adicione exatamente `http://localhost:3333/oauth2callback` como URI de redirecionamento autorizado. Se o app ficar em modo **Testing**, adicione sua própria conta em **Test users**.
3. Copie o Client ID e o Client Secret para o `.env` local (`GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`). Não os envie pelo chat nem os adicione ao Git.
4. Execute `node scripts/autorizar-google-drive.cjs`. Abra o endereço exibido, entre na conta dona do Meu Drive e autorize o acesso. O script cria a pasta privada `Site` (ou renomeia a pasta de app já configurada no `.env`) e imprime `GOOGLE_REFRESH_TOKEN` e `GOOGLE_DRIVE_FOLDER_ID` no terminal.
5. Cadastre essas duas variáveis, junto com Client ID e Client Secret, no ambiente onde o backend Express roda (por exemplo, variáveis **Production** e **Preview** da Vercel se ele estiver configurado como Function). Trate todas como segredos, não conceda permissões “qualquer pessoa com o link” à pasta e faça um novo deploy.

O aplicativo pede somente o escopo `drive.file`, limitado aos arquivos criados por ele. Se a tela OAuth estiver em modo **Testing**, o Google pode expirar o refresh token após 7 dias; para uso contínuo, publique o consentimento em **Production** e conclua as verificações que o Google Console solicitar. Guarde o ID da pasta no `.env` local para reutilizá-la. Para configurar a pasta app existente como `Site`, execute `node scripts/configurar-pasta-google-drive.cjs`; para transferir fotos locais de membros e atualizar as referências no banco, execute `node scripts/migrar-fotos-membros-drive.cjs`. O script de migração mantém os arquivos locais como cópia e processa apenas URLs `/uploads/membros/<uuid>.webp`. Verifique se o `.env` aponta para o banco correto antes de executá-lo. Depois de alterar `.env`, reinicie o servidor local: as variáveis são lidas na inicialização.

## 6. Testar (outro terminal; ambiente local apenas)

```powershell
node database/scripts/test_api.cjs
```

Teste automático da API: autorização, login, CRUD de eventos, formato data/hora, tags, relacionamento de membro, capa/galeria, privacidade, rollback, exclusão em cascata e logout. A execução cria registros temporários; execute apenas em desenvolvimento, nunca em produção.

Depois, valide no navegador: Início, Eventos, Sobre, detalhe, login admin, cadastrar evento, editar a capa e adicionar fotos à galeria por envio de arquivos, incluir duas tags, selecionar membro, excluir evento temporário. Não use dados reais como teste de escrita.

## 7. Git, backup e pendências

O novo `.gitignore` ignora SQLite, dados gerados em `database/private`, .env e backups. Ignorar não retira arquivos já rastreados: depois de fazer backup, `git rm --cached -- database.db` retira o banco do próximo commit sem apagá-lo do disco. Confirme com `git status --short`. Se o histórico já contém dados pessoais, tratar com os responsáveis pelo repositório, sem reescrever histórico unilateralmente.

Antes de produção, definir hospedagem, papel de aplicação de mínimo privilégio, TLS e política de backup/restauração, armazenamento persistente das imagens, categorias adicionais e data real do evento 58. Guardar a matrícula internamente é autorização de migração, não de divulgação pública. O sistema atual autentica com variáveis de ambiente.

## 8. Evidência de verificação feita antes da entrega

- Inspeção do ZIP, SQLite em leitura e código atual.
- Script Python executado com a base original; integridade ok, sem órfãos; hash da origem preservado; contagens confirmadas; SQL de migração preparado.
- `node --check` nos três arquivos .cjs.
- A integração PostgreSQL original requer validação contra um servidor PostgreSQL configurado. O CRUD de membros foi adaptado para as tabelas PostgreSQL; execute os testes de API acima num banco de desenvolvimento antes de produção.
