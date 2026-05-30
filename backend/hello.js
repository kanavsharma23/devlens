import 'dotenv/config';
import OpenAI from 'openai';

const client = new OpenAI();

const response = await client.chat.completions.create({
  model: 'gpt-4o',
  max_tokens: 200,
  messages: [
    {
      role: 'user',
      content: 'In one sentence, what is a SQL JOIN useful for?'
    }
  ]
});

console.log(response.choices[0].message.content);
