const path = require('path');
const fs = require('fs/promises');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const crypto = require('crypto');
const express = require('express');
const { pool, emTransacao } = require('./db.cjs');
const multer = require('multer');
const sharp = require('sharp');
const driveFotos = require('./googleDrive.cjs');

const { ADMIN_USER, ADMIN_PASSWORD, SESSION_SECRET } = process.env;
if (!ADMIN_USER || !ADMIN_PASSWORD || !SESSION_SECRET) {
    console.error('Faltam variáveis no .env: ADMIN_USER, ADMIN_PASSWORD e SESSION_SECRET.');
    console.error('Copie o .env.example para .env e preencha os valores.');
    process.exit(1);
}

const app = express();
const port = Number(process.env.PORT) || 3000;
const UPLOADS_DIR = path.resolve(__dirname, process.env.UPLOADS_DIR || 'uploads');
const MEMBER_UPLOADS_DIR = path.join(UPLOADS_DIR, 'membros');
const EVENT_UPLOADS_DIR = path.join(UPLOADS_DIR, 'eventos');
const IMAGE_UPLOAD_DIRS = {
    membros: MEMBER_UPLOADS_DIR,
    eventos: EVENT_UPLOADS_DIR,
};

app.use(express.json());

let verificacaoBancoVercel;
app.use('/api', async (req, res, next) => {
    if (!process.env.VERCEL) return next();
    if (!verificacaoBancoVercel) {
        verificacaoBancoVercel = pool.query('SELECT id FROM eventos_api LIMIT 1')
            .then(() => undefined)
            .catch((err) => {
                verificacaoBancoVercel = null;
                throw err;
            });
    }
    try {
        await verificacaoBancoVercel;
        return next();
    } catch (err) {
        console.error('PostgreSQL indisponível ou esquema ausente:', err.code || err.name);
        return res.status(503).json({ error: 'Banco de dados indisponível ou esquema ausente.' });
    }
});

function criarUploadImagem(fileSize) {
    return multer({
        storage: multer.memoryStorage(),
        limits: {
            fileSize,
            files: 1,
            fields: 5,
            fieldNameSize: 100,
            fieldSize: 256 * 1024,
        },
        fileFilter(req, file, callback) {
            if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
                callback(new Error('Envie uma imagem JPEG, PNG ou WebP.'));
                return;
            }
            callback(null, true);
        },
    });
}

const uploadImagem = criarUploadImagem(5 * 1024 * 1024);
const uploadImagemGaleria = criarUploadImagem(4 * 1024 * 1024);

function receberImagem(campo, uploader = uploadImagem) {
    return (req, res, next) => {
        uploader.single(campo)(req, res, (err) => {
            if (!err) return next();
            const status = err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE'
                ? 413
                : 400;
            res.status(status).json({ error: err.message });
        });
    };
}
const receberFotoMembro = receberImagem('foto');
const receberCapaEvento = receberImagem('capa');

// ---------- Sessão de admin ----------
// O cookie guarda "usuario.expiracao.assinatura". A assinatura (HMAC com o
// SESSION_SECRET) impede que alguém fabrique ou altere o cookie no navegador.

const COOKIE_SESSAO = 'admin_sessao';
const DURACAO_SESSAO_MS = 8 * 60 * 60 * 1000; // 8 horas

function assinar(texto) {
    return crypto.createHmac('sha256', SESSION_SECRET).update(texto).digest('base64url');
}

// Compara em tempo constante, para não vazar informação pelo tempo de resposta
function iguais(a, b) {
    const hashA = crypto.createHash('sha256').update(String(a)).digest();
    const hashB = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function criarToken(usuario) {
    const dados = `${Buffer.from(usuario).toString('base64url')}.${Date.now() + DURACAO_SESSAO_MS}`;
    return `${dados}.${assinar(dados)}`;
}

/** Devolve o usuário se o token for válido e não tiver expirado; senão null. */
function lerToken(token) {
    const partes = String(token || '').split('.');
    if (partes.length !== 3) return null;

    const [usuario64, expira, assinatura] = partes;
    if (!iguais(assinatura, assinar(`${usuario64}.${expira}`))) return null;
    if (!Number.isFinite(Number(expira)) || Number(expira) < Date.now()) return null;

    return Buffer.from(usuario64, 'base64url').toString();
}

function lerCookie(req, nome) {
    const cookies = req.headers.cookie || '';
    for (const parte of cookies.split(';')) {
        const [chave, ...valor] = parte.trim().split('=');
        if (chave === nome) {
            try { return decodeURIComponent(valor.join('=')); } catch { return null; }
        }
    }
    return null;
}

function usuarioDaSessao(req) {
    return lerToken(lerCookie(req, COOKIE_SESSAO));
}

const OPCOES_COOKIE = {
    httpOnly: true, // o JavaScript da página não consegue ler o cookie
    sameSite: 'lax', // não é enviado por formulários de outros sites
    secure: process.env.NODE_ENV === 'production', // só HTTPS em produção
    path: '/',
};

/** "Porteiro": só deixa passar quem tem sessão de admin válida. */
function exigirAdmin(req, res, next) {
    if (!usuarioDaSessao(req)) {
        res.status(401).json({ error: 'Não autorizado. Faça login como administrador.' });
        return;
    }
    next();
}

app.post('/api/login', (req, res) => {
    const { usuario, senha } = req.body ?? {};
    const usuarioOk = iguais(usuario ?? '', ADMIN_USER);
    const senhaOk = iguais(senha ?? '', ADMIN_PASSWORD);

    if (!usuarioOk || !senhaOk) {
        res.status(401).json({ error: 'Usuário ou senha incorretos.' });
        return;
    }

    res.cookie(COOKIE_SESSAO, criarToken(ADMIN_USER), {
        ...OPCOES_COOKIE,
        maxAge: DURACAO_SESSAO_MS,
    });
    res.json({ message: 'sucesso', data: { admin: true, usuario: ADMIN_USER } });
});

app.post('/api/logout', (req, res) => {
    res.clearCookie(COOKIE_SESSAO, OPCOES_COOKIE);
    res.json({ message: 'sucesso' });
});

// O front-end pergunta aqui se quem está navegando é admin
app.get('/api/sessao', (req, res) => {
    const usuario = usuarioDaSessao(req);
    res.json({ message: 'sucesso', data: { admin: Boolean(usuario), usuario } });
});

// ---------- API PostgreSQL ----------
// Projeções explícitas: matrícula nunca é devolvida por estas rotas públicas.
const COLUNAS_MEMBRO = 'm.id, m.nome, m.foto_url, m.funcao';
const COLUNAS_MEMBRO_ADMIN = 'id, nome, foto_url, funcao, ativo';
const PROJETOS = new Set(['cdi', 'lab', '-']);
const CATEGORIAS = new Set(['apresentacao', 'oficina', 'terca', 'Ensaio']);

function falha(res, err, aviso) {
    const codigosValidacao = new Set(['22001','22003','22007','22008','22P02','23502','23503','23505','23514']);
    if (codigosValidacao.has(err.code)) {
        return res.status(400).json({
            error: 'Dados inválidos ou relacionamento inexistente.',
            ...(aviso ? { aviso } : {}),
        });
    }
    console.error('Erro na operação PostgreSQL:', err.code || err.name);
    return res.status(500).json({
        error: 'Falha interna ao acessar o banco.',
        ...(aviso ? { aviso } : {}),
    });
}
function idValido(valor) {
    if (typeof valor !== 'number' && (typeof valor !== 'string' || !/^\d+$/.test(valor))) return null;
    const n = Number(valor);
    return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

function erroHttp(status, mensagem) {
    const erro = new Error(mensagem);
    erro.status = status;
    return erro;
}

async function armazenarImagem(arquivo, tipo, evento) {
    let buffer;
    let metadata;
    try {
        const imagem = sharp(arquivo.buffer, { failOn: 'error', limitInputPixels: 25_000_000 });
        metadata = await imagem.metadata();
        if (!['jpeg', 'png', 'webp'].includes(metadata.format)) {
            throw erroHttp(400, 'O conteúdo enviado não é uma imagem JPEG, PNG ou WebP válida.');
        }
        if (!metadata.width || !metadata.height ||
            metadata.width * metadata.height > 25_000_000) {
            throw erroHttp(413, 'A imagem excede o limite de resolução permitido.');
        }
        const dimensoes = tipo === 'eventos'
            ? { width: 1600, height: 900 }
            : { width: 800, height: 800 };
        const jaOtimizada = metadata.format === 'webp' &&
            metadata.width <= dimensoes.width &&
            metadata.height <= dimensoes.height &&
            (!metadata.orientation || metadata.orientation === 1);
        buffer = jaOtimizada
            ? arquivo.buffer
            : await sharp(arquivo.buffer, {
                failOn: 'error',
                limitInputPixels: 25_000_000,
            })
                .rotate()
                .resize({ ...dimensoes, fit: 'inside', withoutEnlargement: true })
                .webp({ quality: 82 })
                .toBuffer();
    } catch (erro) {
        if (erro.status) throw erro;
        throw erroHttp(400, 'Não foi possível processar a imagem enviada.');
    }

    const nomeArquivo = `${crypto.randomUUID()}.webp`;
    const driveSolicitado = Boolean(
        process.env.VERCEL ||
        process.env.GOOGLE_CLIENT_ID ||
        process.env.GOOGLE_CLIENT_SECRET ||
        process.env.GOOGLE_REFRESH_TOKEN ||
        process.env.GOOGLE_DRIVE_FOLDER_ID
    );
    if (driveSolicitado) {
        let fileId;
        try {
            fileId = await driveFotos.enviarFoto(buffer, nomeArquivo, { tipo, evento });
        } catch (erro) {
            console.error('Falha ao armazenar imagem no Google Drive:', erro.code || erro.name);
            throw erroHttp(502, 'Não foi possível enviar a imagem para o Google Drive.');
        }
        return { url: `/api/imagens/${tipo}/${fileId}`, fileId };
    }

    const diretorio = IMAGE_UPLOAD_DIRS[tipo];
    await fs.mkdir(diretorio, { recursive: true });
    const caminho = path.join(diretorio, nomeArquivo);
    await fs.writeFile(caminho, buffer, { flag: 'wx' });
    return { url: `/uploads/${tipo}/${nomeArquivo}`, caminho };
}

function idDriveDeImagem(url, tipo) {
    const prefixo = `/api/imagens/${tipo}/`;
    if (typeof url !== 'string' || !url.startsWith(prefixo)) return null;
    const fileId = url.slice(prefixo.length);
    return /^[\da-z_-]+$/i.test(fileId) ? fileId : null;
}

async function descartarImagemEnviada(imagem) {
    if (imagem.fileId) {
        try {
            await driveFotos.excluirFoto(imagem.fileId);
        } catch (erro) {
            if (erro.code !== 404 && erro.response?.status !== 404) throw erro;
        }
        return;
    }

    if (imagem.caminho) {
        try {
            await fs.unlink(imagem.caminho);
        } catch (erro) {
            if (erro.code !== 'ENOENT') throw erro;
        }
    }
}

async function avisoSeFalharDescarte(imagem) {
    if (!imagem) return null;
    try {
        await descartarImagemEnviada(imagem);
        return null;
    } catch (erro) {
        console.error('Não foi possível remover uma imagem enviada sem uso:', erro.code || erro.name);
        return 'Não foi possível remover a nova imagem do armazenamento.';
    }
}

function caminhoDeFotoMembro(url) {
    const prefixo = '/uploads/membros/';
    if (typeof url !== 'string' || !url.startsWith(prefixo)) return null;
    const nomeArquivo = url.slice(prefixo.length);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.webp$/i.test(nomeArquivo)) {
        return null;
    }
    return path.join(MEMBER_UPLOADS_DIR, nomeArquivo);
}

async function limparFotoMembroSeSemUso(url) {
    const fileId = idDriveDeImagem(url, 'membros');
    const caminho = caminhoDeFotoMembro(url);
    if (!fileId && !caminho) return false;

    const referencias = await pool.query(
        'SELECT COUNT(*)::integer AS total FROM membros WHERE foto_url = $1',
        [url]
    );
    if (referencias.rows[0].total > 0) return false;

    if (fileId) {
        try {
            await driveFotos.excluirFoto(fileId);
        } catch (erro) {
            if (erro.code !== 404 && erro.response?.status !== 404) throw erro;
        }
        return true;
    }

    try {
        await fs.unlink(caminho);
    } catch (erro) {
        if (erro.code !== 'ENOENT') throw erro;
    }
    return true;
}

async function avisoSeFalharLimpeza(url) {
    try {
        await limparFotoMembroSeSemUso(url);
        return null;
    } catch (erro) {
        console.error(`Não foi possível limpar a foto ${url}:`, erro);
        return 'Não foi possível remover uma imagem obsoleta do armazenamento.';
    }
}

function textoOuNulo(valor) {
    if (valor === undefined || valor === null) return null;
    if (typeof valor !== 'string') throw new TypeError('Texto inválido');
    return valor.trim() || null;
}
function listaDeTextos(valor) {
    if (valor === undefined || valor === null) return [];
    if (!Array.isArray(valor)) throw new TypeError('Lista inválida');
    return [...new Set(valor.map(textoOuNulo).filter(Boolean))];
}

function lerCorpoMembro(corpo = {}) {
    if (!corpo || typeof corpo !== 'object' || Array.isArray(corpo)) {
        return { erro: 'Dados do membro inválidos' };
    }

    const nome = textoOuNulo(corpo.nome);
    const funcao = textoOuNulo(corpo.funcao) ?? 'Participante';
    const fotoUrl = textoOuNulo(corpo.foto_url);

    if (!nome) return { erro: 'O nome do membro é obrigatório' };
    if (nome.length > 100) return { erro: 'O nome deve ter no máximo 100 caracteres' };
    if (funcao.length > 100) return { erro: 'A função deve ter no máximo 100 caracteres' };
    if (fotoUrl && fotoUrl.length > 255) {
        return { erro: 'A URL da foto deve ter no máximo 255 caracteres' };
    }
    if (fotoUrl && /^[a-z][a-z\d+.-]*:/i.test(fotoUrl) &&
        !/^https?:\/\//i.test(fotoUrl)) {
        return { erro: 'Use uma URL HTTP(S) ou um caminho de imagem local válido' };
    }

    return {
        campos: [
            nome,
            fotoUrl,
            funcao,
            [false, 0, 'false', '0'].includes(corpo.ativo) ? 0 : 1,
        ],
    };
}

function lerCorpoEvento(corpo = {}) {
    try {
        const nome = textoOuNulo(corpo.nome);
        const data = textoOuNulo(corpo.data);
        const hora = textoOuNulo(corpo.hora);
        const proj = textoOuNulo(corpo.proj) ?? '-';
        const categoria = textoOuNulo(corpo.categoria);
        if (!nome) return { erro: 'O nome é obrigatório' };
        if (!data || !/^\d{4}-\d{2}-\d{2}$/.test(data)) return { erro: 'Data inválida (use AAAA-MM-DD)' };
        if (hora && !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(hora)) return { erro: 'Horário inválido' };
        if (!PROJETOS.has(proj)) return { erro: 'Projeto inválido' };
        if (categoria && !CATEGORIAS.has(categoria)) return { erro: 'Categoria inválida' };
        if (corpo.concluido != null && ![true,false,0,1].includes(corpo.concluido)) return { erro: 'Conclusão inválida' };
        if (corpo.membros != null && !Array.isArray(corpo.membros)) return { erro: 'Lista de membros inválida' };
        const membros = (corpo.membros ?? []).map(idValido);
        if (membros.includes(null)) return { erro: 'ID de membro inválido' };
        return {
            campos: [nome,data,hora,textoOuNulo(corpo.local) ?? 'Sala dos Projetos Culturais',
                textoOuNulo(corpo.descr),textoOuNulo(corpo.descr_g),proj,categoria,
                Boolean(corpo.concluido),textoOuNulo(corpo.entrada)],
            capa: textoOuNulo(corpo.capa_url),
            membros: [...new Set(membros)], tags: listaDeTextos(corpo.tags), imagens: listaDeTextos(corpo.imagens),
        };
    } catch { return { erro: 'Formato dos campos do evento inválido' }; }
}

async function listar(res, sql, params = []) {
    try {
        const { rows } = await pool.query(sql, params);
        return res.json({ message: 'sucesso', data: rows });
    } catch (err) { return falha(res, err); }
}
app.get('/api/eventos', (req, res) => listar(res, 'SELECT * FROM eventos_api ORDER BY data ASC, id ASC'));
app.get('/api/membros', (req, res) => listar(res, `SELECT ${COLUNAS_MEMBRO}, m.ativo FROM membros m ORDER BY m.nome ASC, m.id ASC`));
async function transmitirImagemDrive(req, res, tipo) {
    const fileId = idDriveDeImagem(`/api/imagens/${tipo}/${req.params.fileId}`, tipo);
    if (!fileId) return res.status(404).end();

    try {
        const url = `/api/imagens/${tipo}/${fileId}`;
        const referencia = tipo === 'membros'
            ? await pool.query(
                'SELECT 1 FROM membros WHERE foto_url = $1 LIMIT 1',
                [url]
            )
            : await pool.query(`SELECT 1 FROM imagens i
                WHERE i.url = $1 AND (
                    EXISTS (SELECT 1 FROM eventos e WHERE e.capa_id = i.id)
                    OR EXISTS (SELECT 1 FROM evento_imagem ei WHERE ei.imagem_id = i.id)
                ) LIMIT 1`, [url]);
        if (!referencia.rowCount) return res.status(404).end();

        const imagem = await driveFotos.transmitirFoto(fileId);
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        imagem.on('error', (erro) => {
            console.error('Falha ao transmitir imagem do Google Drive:', erro.code || erro.name);
            if (!res.headersSent) res.status(502).end();
            else res.destroy();
        });
        imagem.pipe(res);
    } catch (err) {
        if (err.code === 404 || err.response?.status === 404) return res.status(404).end();
        console.error('Falha ao obter imagem do Google Drive:', err.code || err.name);
        return res.status(502).json({ error: 'Não foi possível carregar a imagem.' });
    }
}
app.get('/api/imagens/membros/:fileId', (req, res) => transmitirImagemDrive(req, res, 'membros'));
app.get('/api/imagens/eventos/:fileId', (req, res) => transmitirImagemDrive(req, res, 'eventos'));
app.post('/api/membros', exigirAdmin, receberFotoMembro, async (req, res) => {
    const membro = lerCorpoMembro(req.body);
    if (membro.erro) return res.status(400).json({ error: membro.erro });

    let fotoNova;
    try {
        if (req.file) {
            fotoNova = await armazenarImagem(req.file, 'membros');
            membro.campos[1] = fotoNova.url;
        }
        const { rows } = await pool.query(
            `INSERT INTO membros (nome, foto_url, funcao, ativo)
             VALUES ($1, $2, $3, $4) RETURNING ${COLUNAS_MEMBRO_ADMIN}`,
            membro.campos
        );
        return res.status(201).json({ message: 'sucesso', data: rows[0] });
    } catch (err) {
        const aviso = fotoNova ? await avisoSeFalharLimpeza(fotoNova.url) : null;
        if (err.status) {
            return res.status(err.status).json({
                error: err.message,
                ...(aviso ? { aviso } : {}),
            });
        }
        console.error('Erro ao criar membro:', err.code || err.name);
        return res.status(500).json({
            error: 'Falha interna ao criar membro.',
            ...(aviso ? { aviso } : {}),
        });
    }
});
app.put('/api/membro/:id', exigirAdmin, receberFotoMembro, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    const membro = lerCorpoMembro(req.body);
    if (membro.erro) return res.status(400).json({ error: membro.erro });

    let fotoNova;
    try {
        const { rows: anteriores } = await pool.query(
            'SELECT foto_url FROM membros WHERE id = $1',
            [id]
        );
        if (!anteriores.length) {
            return res.status(404).json({ message: 'Membro não encontrado' });
        }
        const fotoAnterior = anteriores[0].foto_url;

        if (req.file) {
            fotoNova = await armazenarImagem(req.file, 'membros');
            membro.campos[1] = fotoNova.url;
        } else if (['true', '1'].includes(String(req.body.remover_foto))) {
            membro.campos[1] = null;
        } else if (req.body.foto_url === undefined) {
            membro.campos[1] = fotoAnterior;
        }

        const { rows } = await pool.query(
            `UPDATE membros SET nome = $1, foto_url = $2, funcao = $3, ativo = $4
             WHERE id = $5 RETURNING ${COLUNAS_MEMBRO_ADMIN}`,
            [...membro.campos, id]
        );
        if (!rows.length) {
            const aviso = fotoNova ? await avisoSeFalharLimpeza(fotoNova.url) : null;
            return res.status(404).json({
                message: 'Membro não encontrado',
                ...(aviso ? { aviso } : {}),
            });
        }

        const fotoAlterada = fotoAnterior !== rows[0].foto_url;
        const aviso = fotoAlterada ? await avisoSeFalharLimpeza(fotoAnterior) : null;
        return res.json({
            message: 'sucesso',
            data: rows[0],
            ...(aviso ? { aviso } : {}),
        });
    } catch (err) {
        const aviso = fotoNova ? await avisoSeFalharLimpeza(fotoNova.url) : null;
        if (err.status) {
            return res.status(err.status).json({
                error: err.message,
                ...(aviso ? { aviso } : {}),
            });
        }
        console.error('Erro ao atualizar membro:', err.code || err.name);
        return res.status(500).json({
            error: 'Falha interna ao atualizar membro.',
            ...(aviso ? { aviso } : {}),
        });
    }
});
app.delete('/api/membro/:id', exigirAdmin, async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    const confirmarVinculos = req.query.forcar === '1';

    try {
        const removido = await emTransacao(async (cliente) => {
            const { rows } = await cliente.query(
                'SELECT id, foto_url FROM membros WHERE id = $1 FOR UPDATE',
                [id]
            );
            if (!rows.length) throw erroHttp(404, 'Membro não encontrado');

            const vinculos = await cliente.query(
                'SELECT COUNT(*)::integer AS total FROM evento_membro WHERE membro_id = $1',
                [id]
            );
            const totalVinculos = vinculos.rows[0].total;
            if (totalVinculos > 0 && !confirmarVinculos) {
                const erro = erroHttp(
                    409,
                    'Este membro está associado a eventos. Confirme a remoção para desvinculá-lo.'
                );
                erro.vinculos = totalVinculos;
                throw erro;
            }

            if (totalVinculos > 0) {
                await cliente.query('DELETE FROM evento_membro WHERE membro_id = $1', [id]);
            }
            await cliente.query('DELETE FROM membros WHERE id = $1', [id]);
            return rows[0];
        });
        const aviso = await avisoSeFalharLimpeza(removido.foto_url);
        return res.json({ message: 'sucesso', ...(aviso ? { aviso } : {}) });
    } catch (err) {
        if (err.status) {
            return res.status(err.status).json({
                error: err.message,
                ...(err.vinculos ? { vinculos: err.vinculos } : {}),
            });
        }
        return falha(res, err);
    }
});
app.get('/api/evento/:id', async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    try {
        const { rows } = await pool.query('SELECT * FROM eventos_api WHERE id = $1', [id]);
        if (!rows.length) return res.status(404).json({ message: 'Evento não encontrado' });
        return res.json({ message: 'sucesso', data: rows[0] });
    } catch (err) { return falha(res, err); }
});
app.get('/api/evento/:id/membros', (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    return listar(res, `SELECT ${COLUNAS_MEMBRO} FROM membros m
        JOIN evento_membro em ON em.membro_id=m.id WHERE em.evento_id=$1 ORDER BY m.nome,m.id`, [id]);
});
app.get('/api/evento/:id/imagens', (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    return listar(res, `SELECT i.id,i.url FROM imagens i JOIN evento_imagem ei ON ei.imagem_id=i.id
        WHERE ei.evento_id=$1 ORDER BY i.id`, [id]);
});
app.post('/api/evento/:id/imagens', exigirAdmin, receberImagem('imagem', uploadImagemGaleria), async (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    if (!req.file) return res.status(400).json({ error: 'Selecione uma imagem para a galeria.' });

    let imagemNova;
    try {
        const { rows: eventos } = await pool.query(
            'SELECT nome, data::text AS data FROM eventos WHERE id=$1',
            [id]
        );
        if (!eventos.length) return res.status(404).json({ message: 'Evento não encontrado' });
        imagemNova = await armazenarImagem(req.file, 'eventos', eventos[0]);
        const adicionada = await emTransacao(async (cliente) => {
            const evento = await cliente.query('SELECT id FROM eventos WHERE id=$1 FOR UPDATE', [id]);
            if (!evento.rowCount) return null;
            const imagemId = await obterImagem(cliente, imagemNova.url);
            await cliente.query(
                `INSERT INTO evento_imagem(evento_id, imagem_id) VALUES($1, $2)
                 ON CONFLICT(evento_id, imagem_id) DO NOTHING`,
                [id, imagemId]
            );
            return { id: imagemId, url: imagemNova.url };
        });
        if (!adicionada) {
            const aviso = await avisoSeFalharDescarte(imagemNova);
            return res.status(404).json({
                message: 'Evento não encontrado',
                ...(aviso ? { aviso } : {}),
            });
        }
        return res.status(201).json({ message: 'sucesso', data: adicionada });
    } catch (err) {
        const aviso = await avisoSeFalharDescarte(imagemNova);
        if (err.status) {
            return res.status(err.status).json({
                error: err.message,
                ...(aviso ? { aviso } : {}),
            });
        }
        return falha(res, err, aviso);
    }
});
app.get('/api/evento/:id/tags', (req, res) => {
    const id = idValido(req.params.id);
    if (!id) return res.status(400).json({ error: 'ID inválido' });
    return listar(res, 'SELECT tag FROM evento_tag WHERE evento_id=$1 ORDER BY tag', [id]);
});

// As operações de escrita compartilham UM cliente do pool durante toda a transação.
async function obterImagem(cliente, url) {
    if (!url) return null;
    // UNIQUE(url) + upsert impede duplicação mesmo sob concorrência.
    const { rows } = await cliente.query(`INSERT INTO imagens(url) VALUES($1)
        ON CONFLICT(url) DO UPDATE SET url=EXCLUDED.url RETURNING id`, [url]);
    return rows[0].id;
}
async function salvarRelacoes(cliente, id, evento) {
    await cliente.query('DELETE FROM evento_membro WHERE evento_id=$1', [id]);
    if (evento.membros.length) await cliente.query(`INSERT INTO evento_membro(evento_id,membro_id)
        SELECT $1, unnest($2::integer[])`, [id, evento.membros]);
    await cliente.query('DELETE FROM evento_tag WHERE evento_id=$1', [id]);
    if (evento.tags.length) await cliente.query(`INSERT INTO evento_tag(evento_id,tag)
        SELECT $1, unnest($2::text[])`, [id, evento.tags]);
    await cliente.query('DELETE FROM evento_imagem WHERE evento_id=$1', [id]);
    const ids = [];
    // Ordem estável de aquisição dos locks de imagens em operações concorrentes.
    for (const url of [...evento.imagens].sort()) ids.push(await obterImagem(cliente, url));
    if (ids.length) await cliente.query(`INSERT INTO evento_imagem(evento_id,imagem_id)
        SELECT $1, unnest($2::integer[])`, [id, ids]);
}
const CAMPOS = 'nome,data,hora,local,descr,descr_g,proj,categoria,concluido,entrada,capa_id';
async function consultaEvento(cliente,id) {
    return (await cliente.query('SELECT * FROM eventos_api WHERE id=$1',[id])).rows[0];
}
app.post('/api/eventos', exigirAdmin, async (req,res) => {
    const evento=lerCorpoEvento(req.body);
    if (evento.erro) return res.status(400).json({error:evento.erro});
    try {
        const criado=await emTransacao(async cliente => {
            const capa=await obterImagem(cliente,evento.capa);
            const {rows}=await cliente.query(`INSERT INTO eventos(${CAMPOS})
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,[...evento.campos,capa]);
            const id=rows[0].id;
            await salvarRelacoes(cliente,id,evento);
            return consultaEvento(cliente,id);
        });
        return res.status(201).json({message:'sucesso',data:criado});
    } catch(err) { return falha(res,err); }
});
app.put('/api/evento/:id', exigirAdmin, receberCapaEvento, async (req,res) => {
    const id=idValido(req.params.id);
    if (!id) return res.status(400).json({error:'ID inválido'});
    let corpo = req.body;
    if (typeof corpo?.evento === 'string') {
        try {
            corpo = JSON.parse(corpo.evento);
        } catch {
            return res.status(400).json({ error: 'Dados do evento inválidos.' });
        }
    }
    const evento=lerCorpoEvento(corpo);
    if (evento.erro) return res.status(400).json({error:evento.erro});
    let capaNova;
    try {
        if (req.file) {
            capaNova = await armazenarImagem(req.file, 'eventos', {
                nome: evento.campos[0],
                data: evento.campos[1],
            });
            evento.capa = capaNova.url;
        }
        const atualizado=await emTransacao(async cliente => {
            // Serializa alterações no mesmo evento e evita a janela de corrida do SQLite antigo.
            const lock=await cliente.query('SELECT id FROM eventos WHERE id=$1 FOR UPDATE',[id]);
            if (!lock.rowCount) return null;
            const capa=await obterImagem(cliente,evento.capa);
            const atribuicoes=CAMPOS.split(',').map((c,i)=>`${c}=$${i+1}`).join(',');
            await cliente.query(`UPDATE eventos SET ${atribuicoes} WHERE id=$12`,[...evento.campos,capa,id]);
            await salvarRelacoes(cliente,id,evento);
            return consultaEvento(cliente,id);
        });
        if (!atualizado) {
            const aviso = await avisoSeFalharDescarte(capaNova);
            return res.status(404).json({
                message: 'Evento não encontrado',
                ...(aviso ? { aviso } : {}),
            });
        }
        return res.json({message:'sucesso',data:atualizado});
    } catch(err) {
        const aviso = await avisoSeFalharDescarte(capaNova);
        if (err.status) {
            return res.status(err.status).json({
                error: err.message,
                ...(aviso ? { aviso } : {}),
            });
        }
        return falha(res, err, aviso);
    }
});
app.delete('/api/evento/:id', exigirAdmin, async (req,res) => {
    const id=idValido(req.params.id);
    if (!id) return res.status(400).json({error:'ID inválido'});
    try {
        // FKs ON DELETE CASCADE eliminam apenas os vínculos; imagens e membros permanecem.
        const resultado=await pool.query('DELETE FROM eventos WHERE id=$1 RETURNING id',[id]);
        if (!resultado.rowCount) return res.status(404).json({message:'Evento não encontrado'});
        return res.json({message:'sucesso'});
    } catch(err) { return falha(res,err); }
});

// /api/* inexistente devolve JSON 404 (e não o index.html do React)
app.use('/api', (req, res) => {
    res.status(404).json({ message: 'Rota não encontrada' });
});

app.use('/uploads/membros', express.static(MEMBER_UPLOADS_DIR, {
    dotfiles: 'deny',
    index: false,
    maxAge: '7d',
    setHeaders(res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
    },
}));
app.use('/uploads/eventos', express.static(EVENT_UPLOADS_DIR, {
    dotfiles: 'deny',
    index: false,
    maxAge: '7d',
    setHeaders(res) {
        res.setHeader('X-Content-Type-Options', 'nosniff');
    },
}));

// ---------- Front-end (build do Vite) ----------

const dist = path.join(__dirname, 'dist');

app.use(express.static(dist));
app.use((req,res)=>res.sendFile(path.join(dist,'index.html')));

// Falhar cedo caso a conexão ou a migração ainda não estejam prontas.
async function iniciar() {
    try {
        await pool.query('SELECT id FROM eventos_api LIMIT 1');
        const servidor=app.listen(port,()=>console.log(`Servidor rodando em http://localhost:${port} (PostgreSQL)`));
        for (const sinal of ['SIGINT','SIGTERM']) process.once(sinal,()=>servidor.close(()=>pool.end().finally(()=>process.exit(0))));
    } catch(err) {
        console.error('PostgreSQL indisponível ou esquema ausente:',err.code||err.name);
        await pool.end();
        process.exitCode=1;
    }
}
module.exports = app;
if (require.main === module) iniciar();
