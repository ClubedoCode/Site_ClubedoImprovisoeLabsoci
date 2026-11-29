const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { google } = require('googleapis');

require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const PORT = 3333;
const REDIRECT_URI = `http://localhost:${PORT}/oauth2callback`;
const ESCOPO = 'https://www.googleapis.com/auth/drive.file';
const NOME_PASTA = 'Site';

async function main() {
    const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env;
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
        console.error('Configure GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET no .env antes de continuar.');
        process.exitCode = 1;
        return;
    }

    const auth = new google.auth.OAuth2(
        GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET,
        REDIRECT_URI
    );
    const estado = crypto.randomBytes(24).toString('hex');
    let concluido = false;

    const server = http.createServer(async (req, res) => {
        const callback = new URL(req.url, REDIRECT_URI);
        if (callback.pathname !== '/oauth2callback') {
            res.writeHead(404).end('Rota nao encontrada.');
            return;
        }
        if (callback.searchParams.get('state') !== estado) {
            res.writeHead(400).end('Estado OAuth invalido. Execute o script novamente.');
            return;
        }
        if (callback.searchParams.has('error')) {
            res.writeHead(400).end('Autorizacao cancelada ou recusada. Feche esta janela.');
            console.error('A autorização do Google Drive foi recusada.');
            concluido = true;
            server.close();
            return;
        }

        try {
            const code = callback.searchParams.get('code');
            if (!code) throw new Error('O Google não retornou o código de autorização.');
            const { tokens } = await auth.getToken(code);
            if (!tokens.refresh_token) {
                throw new Error('O Google não retornou refresh token. Revogue o acesso anterior e tente novamente.');
            }
            auth.setCredentials(tokens);

            const drive = google.drive({ version: 'v3', auth });
            let folderId = process.env.GOOGLE_DRIVE_FOLDER_ID;
            if (folderId) {
                const { data: pasta } = await drive.files.get({
                    fileId: folderId,
                    fields: 'id,mimeType,name',
                });
                if (pasta.mimeType !== 'application/vnd.google-apps.folder') {
                    throw new Error('GOOGLE_DRIVE_FOLDER_ID não aponta para uma pasta.');
                }
                if (pasta.name !== NOME_PASTA) {
                    await drive.files.update({
                        fileId: folderId,
                        requestBody: { name: NOME_PASTA },
                        fields: 'id,name',
                    });
                }
            } else {
                const { data: pasta } = await drive.files.create({
                    requestBody: {
                        name: NOME_PASTA,
                        mimeType: 'application/vnd.google-apps.folder',
                    },
                    fields: 'id',
                });
                folderId = pasta.id;
            }
            if (!folderId) throw new Error('O Google Drive não retornou o ID da pasta.');

            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
                .end('Autorizacao concluida. Volte ao terminal para copiar as variaveis.');
            console.log('\nGuarde estes valores em variáveis secretas (não os envie pelo chat):');
            console.log(`GOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
            console.log(`GOOGLE_DRIVE_FOLDER_ID=${folderId}`);
            console.log('A pasta Site no Meu Drive é privada; não altere suas permissões.');
            concluido = true;
            server.close();
        } catch (error) {
            res.writeHead(500).end('Falha ao concluir a autorizacao. Verifique o terminal.');
            console.error('Falha na autorização do Google Drive:', error.code || error.name);
            concluido = true;
            server.close();
            process.exitCode = 1;
        }
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(PORT, resolve);
    });

    const url = auth.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: [ESCOPO],
        state: estado,
    });
    console.log('Abra este endereço no navegador e autorize sua conta Google:');
    console.log(url);
    console.log(`Aguardando retorno em ${REDIRECT_URI} (limite de 5 minutos)...`);

    const timeout = setTimeout(() => {
        if (concluido) return;
        console.error('Tempo esgotado. Execute o script novamente para tentar outra vez.');
        server.close();
        process.exitCode = 1;
    }, 5 * 60 * 1000);
    timeout.unref();
}

main().catch((error) => {
    console.error('Não foi possível iniciar a autorização:', error.code || error.name);
    process.exitCode = 1;
});
