FROM node:24-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

# Default data/ and uploads/ created at runtime via volume
RUN mkdir -p data uploads

EXPOSE 7766

CMD ["node", "server.js"]
