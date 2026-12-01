import { useState } from 'react';

const IMAGENS_HERO = ['tela.jpg', 'tela2.jpg', 'tela3.jpg', 'tela4.jpg'];

export function useImagemHero(): string {
  const [imagem] = useState(
    () => `/images/${IMAGENS_HERO[Math.floor(Math.random() * IMAGENS_HERO.length)]}`
  );
  return imagem;
}

export function fundoHero(imagem: string): string {
  return `linear-gradient(rgba(0, 0, 0, 0.58), rgba(0, 0, 0, 0.58)), url("${imagem}")`;
}
