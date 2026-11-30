import { useEffect, useRef, useState } from 'react';
import type { Imagem } from '../../types/evento';
import { aoFalharImagem, urlDeImagem } from '../../utils/imagens';

export default function GaleriaEvento({ imagens }: { imagens: Imagem[] }) {
  const [aberta, setAberta] = useState<number | null>(null);
  const botaoFechar = useRef<HTMLButtonElement>(null);
  const gatilho = useRef<HTMLElement | null>(null);
  const total = imagens.length;
  const aberto = aberta !== null;

  useEffect(() => {
    if (!aberto) return;

    const overflowAnterior = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    botaoFechar.current?.focus();

    function aoTeclar(e: KeyboardEvent) {
      if (e.key === 'Escape') setAberta(null);
      else if (e.key === 'ArrowRight') setAberta((i) => (i === null ? i : (i + 1) % total));
      else if (e.key === 'ArrowLeft') setAberta((i) => (i === null ? i : (i - 1 + total) % total));
    }
    window.addEventListener('keydown', aoTeclar);

    return () => {
      window.removeEventListener('keydown', aoTeclar);
      document.body.style.overflow = overflowAnterior;
      gatilho.current?.focus();
    };
  }, [aberto, total]);

  function abrir(indice: number, botao: HTMLElement) {
    gatilho.current = botao;
    setAberta(indice);
  }

  function mover(passo: number) {
    setAberta((i) => (i === null ? i : (i + passo + total) % total));
  }

  const atual = aberta !== null ? imagens[aberta] : null;

  return (
    <div className="info-section">
      <h3 className="section-title">📸 Galeria de Fotos</h3>

      {total === 0 ? (
        <p className="gallery-empty">As fotos deste evento ainda não foram publicadas.</p>
      ) : (
        <div className="galeria-evento-grid">
          {imagens.map((imagem, i) => (
            <button
              type="button"
              className="gallery-thumb"
              key={imagem.id}
              aria-label={`Ampliar foto ${i + 1} de ${total}`}
              onClick={(e) => abrir(i, e.currentTarget)}
            >
              <img
                src={urlDeImagem(imagem.url, 'eventos')}
                alt={`Foto ${i + 1} do evento`}
                loading="lazy"
                onError={aoFalharImagem}
              />
            </button>
          ))}
        </div>
      )}

      {atual && (
        <div
          className="lightbox"
          role="dialog"
          aria-modal="true"
          aria-label="Foto ampliada"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAberta(null);
          }}
        >
          <button
            type="button"
            ref={botaoFechar}
            className="lightbox-close"
            aria-label="Fechar"
            onClick={() => setAberta(null)}
          >
            ✕
          </button>

          {total > 1 && (
            <button
              type="button"
              className="lightbox-nav lightbox-prev"
              aria-label="Foto anterior"
              onClick={() => mover(-1)}
            >
              ‹
            </button>
          )}

          <img
            className="lightbox-img"
            src={urlDeImagem(atual.url, 'eventos')}
            alt={`Foto ${(aberta ?? 0) + 1} de ${total}`}
            onError={aoFalharImagem}
          />

          {total > 1 && (
            <button
              type="button"
              className="lightbox-nav lightbox-next"
              aria-label="Próxima foto"
              onClick={() => mover(1)}
            >
              ›
            </button>
          )}

          <p className="lightbox-count">
            {(aberta ?? 0) + 1} / {total}
          </p>
        </div>
      )}
    </div>
  );
}
