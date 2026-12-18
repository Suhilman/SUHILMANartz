import React from "react";
import styled from "styled-components";

/**
 * Hero name. It used to be an outlined copy with a half-filled "water wave"
 * layer on top, the same effect the preloader already plays, which read as
 * text cut in half. Now a single solid heading.
 */
const Kemi = () => <Title>SUHILMAN</Title>;

export default Kemi;

const Title = styled.h1`
  font-family: var(--font-display);
  font-weight: 700;
  font-size: clamp(2.5rem, 8.5vw, 7rem);
  letter-spacing: -0.04em;
  line-height: 0.95;
  margin: 0;
  color: var(--text-color);
  white-space: nowrap;
  text-align: left;

  @media (max-width: 968px) {
    font-size: clamp(3.5rem, 15vw, 6rem);
    text-align: center;
  }
`;
