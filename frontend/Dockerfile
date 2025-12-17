FROM node:20-slim

WORKDIR /frontend
COPY ./package.json ./package-lock.json* ./
RUN npm install --no-audit --no-fund

COPY ./ ./

EXPOSE 3000
CMD ["npm", "run", "dev"]