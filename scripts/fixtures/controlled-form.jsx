import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'

function Form() {
  const [value, setValue] = useState('')
  const [submitted, setSubmitted] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setSubmitted(value)
      }}
    >
      <input
        id="controlled-input"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <fieldset disabled>
        <input id="disabled-input" />
      </fieldset>
      <input id="quantity" type="number" defaultValue="7" />
      <button id="submit-form">Submit</button>
      <output>{submitted}</output>
    </form>
  )
}

const root = createRoot(document.querySelector('#form'))
flushSync(() => root.render(<Form />))
