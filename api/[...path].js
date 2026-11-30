import app from '../server.cjs';

const ROTA_INTERNA_VALIDA =
    /^(?:evento\/\d+(?:\/(?:membros|imagens|tags))?|membro\/\d+|imagens\/(?:membros|eventos)\/[A-Za-z0-9_-]+)$/;

export default function handler(req, res) {
    const url = new URL(req.url, 'https://vercel.local');
    const rota = url.searchParams.get('__cdi_path');

    if (rota !== null) {
        if (!ROTA_INTERNA_VALIDA.test(rota)) {
            return res.status(404).json({ message: 'Rota não encontrada' });
        }
        url.searchParams.delete('__cdi_path');
        req.url = `/api/${rota}${url.search}`;
    }

    return app(req, res);
}
