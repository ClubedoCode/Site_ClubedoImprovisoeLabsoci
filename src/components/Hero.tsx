import { Link } from 'react-router-dom';
import { useTema } from '../context/TemaContext';
import { fundoHero, useImagemHero } from '../hooks/useImagemHero';
import Navbar from './Navbar';

export default function Hero() {
  const tema = useTema();
  const imagem = useImagemHero();

  return (
    <header
      className="hero"
      id="inicio"
      style={{
        backgroundImage: fundoHero(imagem),
      }}
    >
      <div className="overlay" />

      <Navbar ativa="inicio" />

      <div className="hero-content">
        <p className="hero-subtitle">{tema.subtitulo}</p>
        {tema.subtituloExtra && (
          <p className="hero-subtitle-extra">{tema.subtituloExtra}</p>
        )}
        <h1>FAZER ARTE É UM ATO DE RESISTÊNCIA</h1>
        <p className="hero-text">
          Um espaço de criatividade, expressão e conexão por meio de jogos teatrais,
          oficinas e apresentações que aproximam arte e universidade.
        </p>
        <div className="hero-buttons">
          <Link to="/eventos" className="btn btn-primary">Ver eventos</Link>
          <Link to="/sobre" className="btn btn-secondary">Conheça o projeto</Link>
        </div>
      </div>
    </header>
  );
}